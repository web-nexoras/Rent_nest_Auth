const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  matchesGuestContact,
  sanitizeBookingForGuest,
  atomicCancelBooking,
} = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// POST /api/v1/public/bookings/:code/cancel
const cancelPublicBooking = asyncHandler(async (req, res) => {
  const cleanCode = String(req.params.code || "").trim().toUpperCase();
  const { email, phone, contact, reason = "" } = req.body || {};

  if (!cleanCode || (!email && !phone && !contact)) {
    return res.status(400).json({
      success: false,
      message: "Booking code and guest email or phone are required",
    });
  }

  await expireStaleBookings();

  const existing = await bookingSchema.findOne({ code: cleanCode }).lean();
  if (!existing || !matchesGuestContact(existing, { email, phone, contact })) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const { booking, wasPaid, currentStatus } = await atomicCancelBooking({
    bookingId: existing._id,
    reason,
    actor: "guest",
  });

  if (!booking) {
    return res.status(409).json({
      success: false,
      message: `Cannot cancel booking in '${currentStatus || existing.status}' status`,
    });
  }

  await unitNightSchema.deleteMany({ booking: booking._id, kind: "booking" });
  await invalidateCache("admin", "units", "public");

  bookingEmails
    .sendBookingCancelledOrExpiredEmail({ booking, kind: "cancelled" })
    .catch(() => {});

  return res.status(200).json({
    success: true,
    message: wasPaid
      ? "Booking cancelled. Refund is due and nights have been released."
      : "Booking cancelled and nights have been released.",
    booking: sanitizeBookingForGuest(booking.toObject()),
  });
});

module.exports = { cancelPublicBooking };
