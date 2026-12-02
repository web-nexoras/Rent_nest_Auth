const { asyncHandler } = require("../../middlewares/asyncHandler");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// PATCH /api/v1/admin/bookings/:id/check-in
const checkInBooking = asyncHandler(async (req, res) => {
  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "confirmed") {
    return res.status(409).json({
      success: false,
      message: `Only confirmed bookings can check in (current status: ${booking.status})`,
    });
  }

  const now = new Date();
  booking.status = "checked_in";
  booking.checkedInAt = now;
  booking.statusHistory.push({
    status: "checked_in",
    note: "Guest checked in",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked in successfully",
    booking,
  });
});

module.exports = { checkInBooking };
