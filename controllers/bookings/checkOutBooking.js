const { asyncHandler } = require("../../middlewares/asyncHandler");
const { findBookingByIdOrCode, cancelPendingBookingExtensions } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// PATCH /api/v1/admin/bookings/:id/check-out
const checkOutBooking = asyncHandler(async (req, res) => {
  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "checked_in") {
    return res.status(409).json({
      success: false,
      message: `Only checked-in bookings can check out (current status: ${booking.status})`,
    });
  }

  const now = new Date();
  booking.status = "completed";
  booking.completedAt = now;
  booking.statusHistory.push({
    status: "completed",
    note: "Guest checked out and stay completed",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await cancelPendingBookingExtensions({
    bookingId: booking._id,
    actor: req.user?.email || "admin",
    note: "Booking checked out and completed",
  });
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked out; booking completed",
    booking,
  });
});

module.exports = { checkOutBooking };
