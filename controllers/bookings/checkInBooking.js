const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// PATCH /api/v1/admin/bookings/:id/check-in
const checkInBooking = asyncHandler(async (req, res) => {
  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const now = new Date();
  const booking = await bookingSchema.findOneAndUpdate(
    { _id: existing._id, status: "confirmed" },
    {
      $set: { status: "checked_in", checkedInAt: now },
      $push: {
        statusHistory: {
          status: "checked_in",
          note: "Guest checked in",
          actor: req.user?.email || "admin",
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (!booking) {
    return res.status(409).json({
      success: false,
      message: `Only confirmed bookings can check in (current status: ${existing.status})`,
    });
  }

  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked in successfully",
    booking,
  });
});

module.exports = { checkInBooking };
