const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { verifySslGatewayPayload } = require("./sslCommerzService");
const { enumerateNights } = require("../booking/dates");
const { isDuplicateKeyError } = require("../booking/bookingUtils");
const { sendNoticeEmail } = require("../email/mailService");
const { sendBookingPaymentReceiptEmail } = require("../email/bookingEmails");
const { invalidateCache } = require("../../middlewares/redisCache");

const getClientBaseUrl = () => {
  const first = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
  return first || "http://localhost:3000";
};

const findBookingPaymentFromData = async (data = {}) => {
  const tranId = data.tran_id || data.tranId;
  const paymentId = data.value_a || data.paymentId;

  if (tranId) {
    const byTran = await bookingPaymentSchema.findOne({ tranId: String(tranId).trim() });
    if (byTran) return byTran;
  }
  if (paymentId) {
    const byId = await bookingPaymentSchema.findById(paymentId);
    if (byId) return byId;
  }
  return null;
};

// Shared idempotent settlement logic for booking success callback and IPN
const processBookingPaymentSuccess = async ({ data = {} }) => {
  const payment = await findBookingPaymentFromData(data);
  if (!payment) {
    return { ok: false, statusCode: 404, reason: "Booking payment record not found" };
  }

  const verification = await verifySslGatewayPayload({
    data,
    expectedTranId: payment.tranId,
    expectedAmount: payment.amount,
    expectedCurrency: payment.currency || "BDT",
  });

  if (!verification.ok) {
    return { ok: false, statusCode: 400, reason: verification.reason, payment };
  }

  const validation = verification.validation;
  const booking = await bookingSchema.findById(payment.booking);
  if (!booking) {
    return { ok: false, statusCode: 404, reason: "Associated booking not found", payment };
  }

  if (payment.status === "paid" && ["confirmed", "checked_in", "completed"].includes(booking.status)) {
    return { ok: true, alreadyProcessed: true, outcome: "confirmed", payment, booking };
  }
  if (payment.status === "refund_due" && booking.paymentStatus === "refund_due") {
    return { ok: true, alreadyProcessed: true, outcome: "refund_due", payment, booking };
  }

  const now = new Date();
  await bookingPaymentSchema.findOneAndUpdate(
    { _id: payment._id, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        paidAt: now,
        gateway: {
          valId: validation.val_id || data.val_id,
          bankTranId: validation.bank_tran_id || data.bank_tran_id || payment.tranId,
          cardType: validation.card_type || data.card_type || "SSLCommerz",
          cardIssuer: validation.card_issuer || data.card_issuer || "SSLCommerz",
          storeAmount: Number(validation.store_amount || data.store_amount || payment.amount),
          validationStatus: validation.status,
          raw: validation,
        },
      },
    },
  );

  let outcome = "confirmed";

  if (["approved", "pending"].includes(booking.status)) {
    booking.status = "confirmed";
    booking.paymentStatus = "paid";
    booking.confirmedAt = now;
    booking.approvedAt = booking.approvedAt || now;
    booking.expiresAt = null;
    booking.statusHistory.push({
      status: "confirmed",
      note: `Online payment verified via SSLCommerz (${payment.tranId})`,
      actor: "sslcommerz",
      at: now,
    });
    await booking.save();
  } else if (booking.status === "expired") {
    const unit = await unitSchema.findById(booking.unit).lean();
    const nightsList = enumerateNights(booking.checkIn, booking.checkOut);
    let reacquired = false;

    if (unit && unit.isBookable && !unit.assignedTenant && nightsList.length > 0) {
      const nightDocs = nightsList.map((date) => ({
        property: booking.property,
        unit: booking.unit,
        date,
        booking: booking._id,
        kind: "booking",
      }));

      try {
        await unitNightSchema.insertMany(nightDocs, { ordered: false });
        reacquired = true;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        await unitNightSchema.deleteMany({ booking: booking._id });
      }
    }

    if (reacquired) {
      booking.status = "confirmed";
      booking.paymentStatus = "paid";
      booking.confirmedAt = now;
      booking.expiresAt = null;
      booking.statusHistory.push({
        status: "confirmed",
        note: `Late payment verified (${payment.tranId}); nights were free and re-acquired`,
        actor: "sslcommerz",
        at: now,
      });
      await booking.save();
    } else {
      outcome = "refund_due";
      booking.paymentStatus = "refund_due";
      booking.statusHistory.push({
        status: booking.status,
        note: `Payment received (${payment.tranId}) after expiry, but nights are no longer available. Refund due.`,
        actor: "sslcommerz",
        at: now,
      });
      await booking.save();
      await bookingPaymentSchema.updateOne({ _id: payment._id }, { $set: { status: "refund_due" } });

      if (process.env.NOTIFY_EMAIL || process.env.SMTP_USER || process.env.EMAIL_USER) {
        sendNoticeEmail({
          subject: `Refund Required: Late Payment on Expired Booking ${booking.code}`,
          title: "Refund Required for Expired Booking",
          message: `Payment ${payment.tranId} (${payment.amount} BDT) arrived after booking ${booking.code} expired and the dates were no longer available.`,
          details: {
            "Booking Code": booking.code,
            Guest: `${booking.guest.name} (${booking.guest.email})`,
            Dates: `${booking.checkIn} to ${booking.checkOut}`,
            Amount: `${payment.amount} BDT`,
            "Transaction ID": payment.tranId,
          },
        }).catch(() => {});
      }
    }
  } else if (["cancelled", "rejected"].includes(booking.status)) {
    outcome = "refund_due";
    booking.paymentStatus = "refund_due";
    booking.statusHistory.push({
      status: booking.status,
      note: `Payment received (${payment.tranId}) for ${booking.status} booking. Refund due.`,
      actor: "sslcommerz",
      at: now,
    });
    await booking.save();
    await bookingPaymentSchema.updateOne({ _id: payment._id }, { $set: { status: "refund_due" } });
  }

  await invalidateCache("admin", "units", "public");

  const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
  if (outcome === "confirmed") {
    Promise.all([
      unitSchema.findById(booking.unit).select("unitNumber").lean(),
      categorySchema.findById(booking.category).select("name").lean(),
    ])
      .then(([unitDoc, catDoc]) =>
        sendBookingPaymentReceiptEmail({
          booking,
          unit: unitDoc,
          category: catDoc,
          payment: updatedPayment,
        }),
      )
      .catch(() => {});
  }

  return { ok: true, alreadyProcessed: false, outcome, payment: updatedPayment, booking };
};

module.exports = {
  getClientBaseUrl,
  findBookingPaymentFromData,
  processBookingPaymentSuccess,
};
