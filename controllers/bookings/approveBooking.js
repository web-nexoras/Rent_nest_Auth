const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const bookingEmails = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/approve
const approveBooking = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const existing = await findBookingByIdOrCode(req.params.id);
  if (!existing) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  const property = await getOrInitProperty();
  const now = new Date();
  const holdHours = Number(property.approvedHoldHours || 12);
  const expiresAt = new Date(now.getTime() + holdHours * 60 * 60 * 1000);
  const extraSet =
    req.body?.adminNotes !== undefined ? { adminNotes: String(req.body.adminNotes).trim() } : {};

  const booking = await bookingSchema.findOneAndUpdate(
    { _id: existing._id, status: "pending" },
    {
      $set: {
        status: "approved",
        approvedAt: now,
        expiresAt,
        ...extraSet,
      },
      $push: {
        statusHistory: {
          status: "approved",
          note: "Approved by admin; awaiting guest payment",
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
      message: `Only legacy pending bookings can be approved (current status: ${current?.status || existing.status})`,
    });
  }

  await invalidateCache("admin", "units", "public");

  const [unitDoc, catDoc] = await Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
  ]);
  bookingEmails
    .sendBookingApprovedEmail({ booking, unit: unitDoc, category: catDoc, property })
    .catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking approved successfully",
    booking,
  });
});

module.exports = { approveBooking };
