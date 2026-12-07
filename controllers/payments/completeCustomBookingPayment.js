const crypto = require("node:crypto");
const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { ensureBookingNightsPresent } = require("../../helpers/booking/bookingUtils");
const bookingEmails = require("../../helpers/email/bookingEmails");
const { invalidateCache } = require("../../middlewares/redisCache");

const ALLOWED_METHODS = new Set(["bKash", "Nagad", "Rocket", "Visa", "Mastercard", "Amex"]);
const MOBILE_METHODS = new Set(["bKash", "Nagad", "Rocket"]);

// POST /api/v1/public/bookings/:code/pay-direct
const completeCustomBookingPayment = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const code = String(req.params.code || "").trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ success: false, message: "Booking code is required" });
  }

  const rawMethod = String(req.body?.method || "").trim();
  const method = Array.from(ALLOWED_METHODS).find(
    (m) => m.toLowerCase() === rawMethod.toLowerCase(),
  );
  if (!method) {
    return res.status(400).json({
      success: false,
      message: "Please select a valid payment method (bKash, Nagad, Rocket, Visa, Mastercard, or Amex)",
    });
  }

  // Validate basic method-specific fields (never persist sensitive PIN/CVV/full PAN)
  let maskedAccount = "";
  if (MOBILE_METHODS.has(method)) {
    const account = String(req.body?.accountNumber || "").replace(/[^0-9+]/g, "");
    if (account.length < 10 || account.length > 15) {
      return res.status(400).json({
        success: false,
        message: `Please enter a valid ${method} mobile number`,
      });
    }
    maskedAccount = `****${account.slice(-4)}`;
  } else {
    const digits = String(req.body?.cardNumber || "").replace(/\D/g, "");
    const expiry = String(req.body?.expiry || "").trim();
    const cvc = String(req.body?.cvc || "").replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) {
      return res.status(400).json({
        success: false,
        message: `Please enter a valid ${method} card number`,
      });
    }
    if (!/^\d{2}\/\d{2}$/.test(expiry)) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid expiry date (MM/YY)",
      });
    }
    if (cvc.length < 3 || cvc.length > 4) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid 3 or 4 digit CVC",
      });
    }
    maskedAccount = `**** **** **** ${digits.slice(-4)}`;
  }

  const booking = await bookingSchema
    .findOne({ code })
    .populate("unit", "unitNumber floor")
    .populate("category", "name");

  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const property = await getOrInitProperty();
  if (!property?.payments?.onlineEnabled) {
    return res.status(409).json({
      success: false,
      message:
        property?.payments?.offlineInstructions ||
        "Online payment is currently disabled. Please complete payment at reception.",
    });
  }

  if (booking.paymentStatus === "paid" && ["confirmed", "checked_in"].includes(booking.status)) {
    return res.status(200).json({
      success: true,
      message: "Booking is already paid and confirmed",
      booking,
    });
  }

  if (booking.status !== "approved") {
    return res.status(409).json({
      success: false,
      message: `Payment can only be completed for approved holds (current status: ${booking.status})`,
    });
  }

  if (booking.expiresAt && booking.expiresAt <= new Date()) {
    return res.status(409).json({
      success: false,
      message: "Booking hold has expired. Please start a new reservation.",
    });
  }

  const amount = Math.round(Number(booking.pricing?.total || 0));
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: "Booking total amount is invalid" });
  }

  const now = new Date();
  const currency = property.currency || "BDT";
  const methodTag = method.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  const tranId = `RN-${methodTag}-${booking.code}-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;

  const updatedBooking = await bookingSchema
    .findOneAndUpdate(
      { _id: booking._id, status: "approved", paymentStatus: { $ne: "paid" } },
      {
        $set: {
          status: "confirmed",
          paymentStatus: "paid",
          paidAt: now,
          expiresAt: null,
        },
        $push: {
          statusHistory: {
            status: "confirmed",
            note: `Payment completed via ${method} (${tranId})`,
            actor: "guest",
            at: now,
          },
        },
      },
      { returnDocument: "after" },
    )
    .populate("unit", "unitNumber floor")
    .populate("category", "name");

  if (!updatedBooking) {
    return res.status(409).json({
      success: false,
      message: "Booking could not be confirmed because its status changed.",
    });
  }

  const payment = await bookingPaymentSchema.create({
    property: booking.property,
    booking: booking._id,
    tranId,
    amount,
    currency,
    method,
    status: "paid",
    paidAt: now,
    gateway: {
      valId: tranId,
      bankTranId: maskedAccount,
      cardType: method,
      cardIssuer: method,
      storeAmount: amount,
      validationStatus: "VALIDATED",
    },
  });

  await ensureBookingNightsPresent(updatedBooking).catch(() => {});
  await invalidateCache("admin", "units", "public");

  // Send receipt email asynchronously
  Promise.all([
    unitSchema.findById(updatedBooking.unit?._id || updatedBooking.unit).select("unitNumber floor").lean(),
    categorySchema.findById(updatedBooking.category?._id || updatedBooking.category).select("name").lean(),
  ])
    .then(([unitDoc, catDoc]) =>
      bookingEmails.sendBookingPaymentReceiptEmail({
        booking: updatedBooking,
        unit: unitDoc,
        category: catDoc,
        payment,
        property,
      }),
    )
    .catch(() => {});

  return res.status(200).json({
    success: true,
    message: `Payment of ${currency} ${amount} confirmed via ${method}! Your unit is now assigned.`,
    booking: updatedBooking,
    payment,
  });
});

module.exports = { completeCustomBookingPayment };
