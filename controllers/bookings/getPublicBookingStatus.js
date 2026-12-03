const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { sanitizeBookingForGuest } = require("../../helpers/booking/bookingUtils");
const { verifyStatusToken } = require("../../helpers/booking/statusToken");

// GET /api/v1/public/bookings/:code/status?token=...
const getPublicBookingStatus = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const cleanCode = String(req.params.code || "").trim().toUpperCase();
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";

  if (!cleanCode || !verifyStatusToken(cleanCode, token)) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  await expireStaleBookings();

  const booking = await bookingSchema
    .findOne({ code: cleanCode })
    .populate("unit", "unitNumber floor floorLevel view images")
    .populate("category", "name slug images bedrooms bathrooms maxGuests")
    .lean();

  if (!booking) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const payments = await bookingPaymentSchema
    .find({ booking: booking._id })
    .select("status amount paidAt -_id")
    .sort({ createdAt: -1 })
    .lean();

  return res.status(200).json({
    success: true,
    booking: sanitizeBookingForGuest(booking),
    payments,
  });
});

module.exports = { getPublicBookingStatus };
