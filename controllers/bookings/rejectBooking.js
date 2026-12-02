const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingRejectedEmail } = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/reject
const rejectBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot reject booking in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";

  booking.status = "rejected";
  booking.rejectedAt = now;
  booking.rejectReason = reason;
  booking.expiresAt = null;
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "rejected",
    note: reason ? `Rejected by admin: ${reason}` : "Rejected by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await unitNightSchema.deleteMany({ booking: booking._id });
  await invalidateCache("admin", "units", "public");

  const unitDoc = await unitSchema.findById(booking.unit).select("unitNumber").lean();
  sendBookingRejectedEmail({ booking, unit: unitDoc, reason }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking rejected and held nights released",
    booking,
  });
});

module.exports = { rejectBooking };
