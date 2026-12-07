const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { findBookingByIdOrCode, cancelPendingBookingExtensions } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// PATCH /api/v1/admin/bookings/:id/check-out
const checkOutBooking = asyncHandler(async (req, res) => {
  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const now = new Date();
  const booking = await bookingSchema.findOneAndUpdate(
    { _id: existing._id, status: { $in: ["checked_in", "confirmed"] } },
    {
      $set: { status: "completed", completedAt: now },
      $push: {
        statusHistory: {
          status: "completed",
          note: "Guest checked out and stay completed",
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
      message: `Cannot check out booking in '${existing.status}' status`,
    });
  }

  await cancelPendingBookingExtensions({
    bookingId: booking._id,
    actor: req.user?.email || "admin",
    note: "Booking checked out and completed",
  });
  await unitNightSchema.deleteMany({ booking: booking._id, kind: "booking" });
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: "Guest checked out; booking completed",
    booking,
  });
});

module.exports = { checkOutBooking };
