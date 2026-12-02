const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { matchesGuestContact, sanitizeBookingForGuest } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingCancelledOrExpiredEmail } = require("../../helpers/email/bookingEmails");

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

  const booking = await bookingSchema.findOne({ code: cleanCode });
  if (!booking || !matchesGuestContact(booking, { email, phone, contact })) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  if (!["pending", "approved", "confirmed"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot cancel booking in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const wasPaid = booking.status === "confirmed" || booking.paymentStatus === "paid";

  booking.status = "cancelled";
  booking.cancelledAt = now;
  booking.cancelReason = typeof reason === "string" ? reason.trim() : "";
  booking.expiresAt = null;
  if (wasPaid) {
    booking.paymentStatus = "refund_due";
  }
  booking.statusHistory.push({
    status: "cancelled",
    note: booking.cancelReason
      ? `Cancelled by guest: ${booking.cancelReason}`
      : "Cancelled by guest",
    actor: "guest",
    at: now,
  });

  await booking.save();
  await unitNightSchema.deleteMany({ booking: booking._id });
  await invalidateCache("admin", "units", "public");

  sendBookingCancelledOrExpiredEmail({ booking, kind: "cancelled" }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: wasPaid
      ? "Booking cancelled. Refund is due and nights have been released."
      : "Booking cancelled and nights have been released.",
    booking: sanitizeBookingForGuest(booking.toObject()),
  });
});

module.exports = { cancelPublicBooking };
