const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// DELETE /api/v1/admin/bookings/:id
const deleteAdminBooking = asyncHandler(async (req, res) => {
  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  await Promise.all([
    unitNightSchema.deleteMany({ booking: existing._id }),
    bookingPaymentSchema.deleteMany({ booking: existing._id }),
  ]);

  await bookingSchema.deleteOne({ _id: existing._id });
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: `Booking ${existing.code} permanently removed and unit nights released`,
  });
});

module.exports = { deleteAdminBooking };
