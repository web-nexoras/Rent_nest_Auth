const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const {
  findBookingByIdOrCode,
  atomicCancelBooking,
} = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/cancel
const adminCancelBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const { booking, wasPaid, currentStatus } = await atomicCancelBooking({
    bookingId: existing._id,
    reason,
    actor: req.user?.email || "admin",
    adminNotes: req.body?.adminNotes,
  });

  if (!booking) {
    return res.status(409).json({
      success: false,
      message: `Cannot cancel booking in '${currentStatus || existing.status}' status`,
    });
  }

  await unitNightSchema.deleteMany({ booking: booking._id, kind: "booking" });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  bookingEmails
    .sendBookingCancelledOrExpiredEmail({ booking, unit: unitDoc, kind: "cancelled" })
    .catch(() => {});

  return res.status(200).json({
    success: true,
    message: wasPaid
      ? "Booking cancelled (refund due) and nights released"
      : "Booking cancelled and nights released",
    booking,
  });
});

module.exports = { adminCancelBooking };
