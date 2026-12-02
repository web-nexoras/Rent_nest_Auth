const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingCancelledOrExpiredEmail } = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/cancel
const adminCancelBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved", "confirmed"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot cancel booking in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const wasPaid = booking.status === "confirmed" || booking.paymentStatus === "paid";

  booking.status = "cancelled";
  booking.cancelledAt = now;
  booking.cancelReason = reason;
  booking.expiresAt = null;
  if (wasPaid) {
    booking.paymentStatus = "refund_due";
  }
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "cancelled",
    note: reason ? `Cancelled by admin: ${reason}` : "Cancelled by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await unitNightSchema.deleteMany({ booking: booking._id });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  sendBookingCancelledOrExpiredEmail({ booking, unit: unitDoc, kind: "cancelled" }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: wasPaid
      ? "Booking cancelled (refund due) and nights released"
      : "Booking cancelled and nights released",
    booking,
  });
});

module.exports = { adminCancelBooking };
