const unitSchema = require("../../models/unitSchema");
const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode, cancelPendingBookingExtensions } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/reject
const rejectBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const now = new Date();
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
  const extraSet =
    req.body?.adminNotes !== undefined ? { adminNotes: String(req.body.adminNotes).trim() } : {};

  const booking = await bookingSchema.findOneAndUpdate(
    { _id: existing._id, status: "pending" },
    {
      $set: {
        status: "rejected",
        rejectedAt: now,
        rejectReason: reason,
        expiresAt: null,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "rejected",
          note: reason ? `Rejected by admin: ${reason}` : "Rejected by admin",
          actor: req.user?.email || "admin",
          at: now,
        },
      },
    },
    { returnDocument: "after" },
  );

  if (!booking) {
    const current = await bookingSchema.findById(existing._id).select("status").lean();
    return res.status(409).json({
      success: false,
      message: `Only legacy pending bookings can be rejected (current status: ${current?.status || existing.status}). Use cancel for active bookings.`,
    });
  }

  await cancelPendingBookingExtensions({ bookingId: booking._id, actor: req.user?.email || "admin", note: "Booking rejected" });
  await unitNightSchema.deleteMany({ booking: booking._id, kind: "booking" });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  bookingEmails.sendBookingRejectedEmail({ booking, unit: unitDoc, reason }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking rejected and held nights released",
    booking,
  });
});

module.exports = { rejectBooking };
