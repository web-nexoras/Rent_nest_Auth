const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { verifySslGatewayPayload } = require("./sslCommerzService");
const { enumerateNights } = require("../booking/dates");
const {
  isDuplicateKeyError,
  notifyAdminRefundDue,
  ensureBookingNightsPresent,
} = require("../booking/bookingUtils");
const { confirmBookingExtension } = require("../booking/extensionService");
const bookingEmails = require("../email/bookingEmails");
const { getOrInitProperty } = require("../property/propertyService");
const { signStatusToken } = require("../booking/statusToken");
const { invalidateCache } = require("../../middlewares/redisCache");

const getClientBaseUrl = () => {
  const first = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
  return first || "http://localhost:3000";
};

const buildBookingRedirectUrl = ({ clientUrl, code, params = {} }) => {
  const cleanCode = String(code || "").trim();
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) search.set(k, String(v));
  }
  if (cleanCode) {
    try {
      search.set("token", signStatusToken(cleanCode));
    } catch (err) {
      console.error("Failed to sign booking redirect status token:", err.message);
    }
  }
  return `${clientUrl}/bookings/${encodeURIComponent(cleanCode)}?${search.toString()}`;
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

const dispatchReceiptEmail = (booking, payment) => {
  Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber floor").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
    getOrInitProperty(),
  ])
    .then(([unitDoc, catDoc, propDoc]) =>
      bookingEmails.sendBookingPaymentReceiptEmail({
        booking,
        unit: unitDoc,
        category: catDoc,
        payment,
        property: propDoc,
      }),
    )
    .catch(() => {});
};

const tryReacquireNightsForExpiredBooking = async (booking) => {
  const unit = await unitSchema.findById(booking.unit).lean();
  const nightsList = enumerateNights(booking.checkIn, booking.checkOut);
  if (!unit || !unit.isBookable || nightsList.length !== booking.nights) {
    return false;
  }

  const existing = await unitNightSchema
    .find({ booking: booking._id })
    .select("date -_id")
    .lean();
  const existingSet = new Set(existing.map((n) => n.date));
  const missingDates = nightsList.filter((d) => !existingSet.has(d));

  if (missingDates.length === 0) {
    return true;
  }

  const nightDocs = missingDates.map((date) => ({
    property: booking.property,
    unit: booking.unit,
    unitNumber: unit.unitNumber || booking.unitNumber || "",
    date,
    booking: booking._id,
    kind: "booking",
  }));

  try {
    await unitNightSchema.insertMany(nightDocs, { ordered: false });
    return true;
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    // Never delete nights owned by another call/booking; only clean up our own partial inserts if count < nights
    const currentCount = await unitNightSchema.countDocuments({ booking: booking._id });
    if (currentCount === booking.nights) {
      return true;
    }
    const insertedIds = err.insertedDocs?.map((d) => d._id) || [];
    if (insertedIds.length > 0) {
      await unitNightSchema.deleteMany({ _id: { $in: insertedIds }, booking: booking._id });
    }
    return false;
  }
};

// Shared atomic, idempotent settlement logic for booking success callback and IPN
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
  const now = new Date();

  // Atomically mark BookingPayment as paid only if not already paid or refund_due
  const updatedPaymentDoc = await bookingPaymentSchema.findOneAndUpdate(
    { _id: payment._id, status: { $nin: ["paid", "refund_due"] } },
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
    { returnDocument: "after" },
  );

  // Branch A: Stay extension payment
  if (payment.extensionId) {
    const paymentObj = updatedPaymentDoc || (await bookingPaymentSchema.findById(payment._id));
    const extResult = await confirmBookingExtension({
      bookingId: payment.booking,
      extensionId: payment.extensionId,
      payment: paymentObj,
      actor: "sslcommerz",
      note: `Online extension payment (${payment.tranId})`,
      allowFromExpired: true,
    });
    if (!extResult.ok) {
      return {
        ok: false,
        statusCode: extResult.statusCode || 409,
        reason: extResult.reason || "Unable to confirm stay extension",
        payment: paymentObj,
        booking: extResult.booking,
      };
    }
    const freshPayment = await bookingPaymentSchema.findById(payment._id).lean();
    return {
      ok: true,
      alreadyProcessed: Boolean(extResult.alreadyProcessed),
      outcome: extResult.outcome,
      payment: freshPayment,
      booking: extResult.booking,
      extension: extResult.extension,
    };
  }

  // 1. Atomic confirmation for pending/approved bookings (sole winner sends email & pushes history)
  const confirmedBooking = await bookingSchema.findOneAndUpdate(
    { _id: payment.booking, status: { $in: ["pending", "approved"] } },
    {
      $set: {
        status: "confirmed",
        paymentStatus: "paid",
        confirmedAt: now,
        expiresAt: null,
      },
      $push: {
        statusHistory: {
          status: "confirmed",
          note: `Online payment verified via SSLCommerz (${payment.tranId})`,
          actor: "sslcommerz",
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (confirmedBooking) {
    const nightCheck = await ensureBookingNightsPresent({
      booking: confirmedBooking,
      paymentId: payment._id,
      tranId: payment.tranId,
    });
    await invalidateCache("admin", "units", "payments", "tenants", "tenant", "public");

    const finalBooking = nightCheck.booking;
    const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
    const outcome = nightCheck.ok ? "confirmed" : "refund_due";

    if (outcome === "confirmed") {
      dispatchReceiptEmail(finalBooking, updatedPayment);
    }

    return {
      ok: true,
      alreadyProcessed: false,
      outcome,
      payment: updatedPayment,
      booking: finalBooking,
    };
  }

  // 2. Missed pending/approved guard -> reload booking to determine state
  const reloaded = await bookingSchema.findById(payment.booking);
  if (!reloaded) {
    return { ok: false, statusCode: 404, reason: "Associated booking not found", payment };
  }

  if (["confirmed", "checked_in", "completed"].includes(reloaded.status)) {
    const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
    return {
      ok: true,
      alreadyProcessed: true,
      outcome: reloaded.paymentStatus === "refund_due" ? "refund_due" : "confirmed",
      payment: updatedPayment,
      booking: reloaded,
    };
  }

  let finalBooking = reloaded;
  let outcome = "refund_due";

  if (reloaded.status === "expired") {
    const reacquired = await tryReacquireNightsForExpiredBooking(reloaded);

    if (reacquired) {
      const reconfirmed = await bookingSchema.findOneAndUpdate(
        { _id: reloaded._id, status: "expired" },
        {
          $set: {
            status: "confirmed",
            paymentStatus: "paid",
            confirmedAt: now,
            expiresAt: null,
          },
          $push: {
            statusHistory: {
              status: "confirmed",
              note: `Late payment verified (${payment.tranId}); nights were free and re-acquired`,
              actor: "sslcommerz",
              at: now,
            },
          },
        },
        { returnDocument: "after" },
      );

      if (reconfirmed) {
        const nightCheck = await ensureBookingNightsPresent({
          booking: reconfirmed,
          paymentId: payment._id,
          tranId: payment.tranId,
        });
        await invalidateCache("admin", "units", "payments", "tenants", "tenant", "public");

        finalBooking = nightCheck.booking;
        outcome = nightCheck.ok ? "confirmed" : "refund_due";
        const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();

        if (outcome === "confirmed") {
          dispatchReceiptEmail(finalBooking, updatedPayment);
        }

        return {
          ok: true,
          alreadyProcessed: false,
          outcome,
          payment: updatedPayment,
          booking: finalBooking,
        };
      }

      // Lost expired->confirmed race to another callback
      const afterRace = await bookingSchema.findById(reloaded._id);
      if (afterRace && ["confirmed", "checked_in", "completed"].includes(afterRace.status)) {
        const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
        return {
          ok: true,
          alreadyProcessed: true,
          outcome: afterRace.paymentStatus === "refund_due" ? "refund_due" : "confirmed",
          payment: updatedPayment,
          booking: afterRace,
        };
      }
    }

    // Reacquire failed or booking remained expired -> mark refund_due atomically
    const markedRefund = await bookingSchema.findOneAndUpdate(
      { _id: reloaded._id, status: "expired", paymentStatus: { $ne: "refund_due" } },
      {
        $set: { paymentStatus: "refund_due" },
        $push: {
          statusHistory: {
            status: "expired",
            note: `Payment received (${payment.tranId}) after expiry, but nights are no longer available. Refund due.`,
            actor: "sslcommerz",
            at: now,
          },
        },
      },
      { returnDocument: "after" },
    );

    await bookingPaymentSchema.updateOne(
      { _id: payment._id },
      { $set: { status: "refund_due" } },
    );

    if (!markedRefund) {
      const current = await bookingSchema.findById(reloaded._id);
      const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
      return {
        ok: true,
        alreadyProcessed: current?.paymentStatus === "refund_due",
        outcome: current?.paymentStatus === "refund_due" ? "refund_due" : "confirmed",
        payment: updatedPayment,
        booking: current || reloaded,
      };
    }

    finalBooking = markedRefund;
    notifyAdminRefundDue({
      booking: finalBooking,
      tranId: payment.tranId,
      amount: payment.amount,
      reason: `Payment ${payment.tranId} (${payment.amount} BDT) arrived after booking ${finalBooking.code} expired and the dates were no longer available.`,
    });
  } else if (["cancelled", "rejected"].includes(reloaded.status)) {
    const markedRefund = await bookingSchema.findOneAndUpdate(
      {
        _id: reloaded._id,
        status: { $in: ["cancelled", "rejected"] },
        paymentStatus: { $ne: "refund_due" },
      },
      {
        $set: { paymentStatus: "refund_due" },
        $push: {
          statusHistory: {
            status: reloaded.status,
            note: `Payment received (${payment.tranId}) for ${reloaded.status} booking. Refund due.`,
            actor: "sslcommerz",
            at: now,
          },
        },
      },
      { returnDocument: "after" },
    );

    await bookingPaymentSchema.updateOne(
      { _id: payment._id },
      { $set: { status: "refund_due" } },
    );

    if (!markedRefund) {
      const current = await bookingSchema.findById(reloaded._id);
      const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
      return {
        ok: true,
        alreadyProcessed: true,
        outcome: "refund_due",
        payment: updatedPayment,
        booking: current || reloaded,
      };
    }

    finalBooking = markedRefund;
    notifyAdminRefundDue({
      booking: finalBooking,
      tranId: payment.tranId,
      amount: payment.amount,
      reason: `Payment ${payment.tranId} received for ${finalBooking.status} booking ${finalBooking.code}. Refund due.`,
    });
  }

  await invalidateCache("admin", "units", "payments", "tenants", "tenant", "public");
  const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();

  return {
    ok: true,
    alreadyProcessed: false,
    outcome,
    payment: updatedPayment,
    booking: finalBooking,
  };
};

module.exports = {
  getClientBaseUrl,
  buildBookingRedirectUrl,
  findBookingPaymentFromData,
  processBookingPaymentSuccess,
};
