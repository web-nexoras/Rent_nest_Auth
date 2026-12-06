const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  verifyGuestBookingAccess,
  validateAndComputeExtension,
} = require("../../helpers/booking/extensionService");

// POST /api/v1/public/bookings/:code/extend/quote
const quoteBookingExtension = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const code = String(req.params.code || "").trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ success: false, message: "Booking code is required" });
  }

  await expireStaleBookings();

  const booking = await bookingSchema.findOne({ code }).lean();
  if (!booking || !verifyGuestBookingAccess(booking, req)) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const calc = await validateAndComputeExtension({
    booking,
    newCheckOut: req.body?.newCheckOut,
  });

  return res.status(200).json({
    success: true,
    quote: {
      bookingCode: booking.code,
      currentCheckOut: calc.fromDate,
      newCheckOut: calc.toDate,
      extraNights: calc.extraNights,
      currentNights: booking.nights,
      newNights: calc.newNights,
      alreadyPaid: calc.alreadyPaid,
      newTotal: calc.newTotal,
      amountDue: calc.amountDue,
      currency: calc.pricing.currency,
      rateType: calc.pricing.rateType,
      breakdown: calc.breakdown,
      paymentHoldMinutes: calc.property?.paymentHoldMinutes ?? 30,
    },
  });
});

module.exports = { quoteBookingExtension };
