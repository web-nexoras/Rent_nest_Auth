const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingApprovedEmail } = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/approve
const approveBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "pending") {
    return res.status(409).json({
      success: false,
      message: `Only pending bookings can be approved (current status: ${booking.status})`,
    });
  }

  const property = await getOrInitProperty();
  const now = new Date();
  const holdHours = Number(property.approvedHoldHours || 12);

  booking.status = "approved";
  booking.approvedAt = now;
  booking.expiresAt = new Date(now.getTime() + holdHours * 60 * 60 * 1000);
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "approved",
    note: "Approved by admin; awaiting guest payment",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();
  await invalidateCache("admin", "units", "public");

  const [unitDoc, catDoc] = await Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
  ]);
  sendBookingApprovedEmail({ booking, unit: unitDoc, category: catDoc, property }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking approved successfully",
    booking,
  });
});

module.exports = { approveBooking };
