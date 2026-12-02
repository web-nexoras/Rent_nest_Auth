const crypto = require("node:crypto");
const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { findBookingByIdOrCode } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingPaymentReceiptEmail } = require("../../helpers/email/bookingEmails");

// PATCH /api/v1/admin/bookings/:id/mark-paid
const markBookingPaid = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const booking = await findBookingByIdOrCode(req.params.id);
  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (!["pending", "approved"].includes(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot mark booking as paid in '${booking.status}' status`,
    });
  }

  const now = new Date();
  const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

  booking.status = "confirmed";
  booking.paymentStatus = "paid";
  booking.confirmedAt = now;
  booking.approvedAt = booking.approvedAt || now;
  booking.expiresAt = null;
  if (req.body?.adminNotes !== undefined) {
    booking.adminNotes = String(req.body.adminNotes).trim();
  }
  booking.statusHistory.push({
    status: "confirmed",
    note: note || "Marked as paid by admin",
    actor: req.user?.email || "admin",
    at: now,
  });

  await booking.save();

  const method =
    typeof req.body?.method === "string" && req.body.method.trim()
      ? req.body.method.trim()
      : "Cash";
  const paymentDoc = await bookingPaymentSchema.create({
    property: booking.property,
    booking: booking._id,
    tranId: `RNB-MANUAL-${booking.code}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    amount: booking.pricing.total,
    currency: booking.pricing.currency || "BDT",
    method,
    status: "paid",
    paidAt: now,
  });

  await invalidateCache("admin", "units", "public");

  const [unitDoc, catDoc] = await Promise.all([
    unitSchema.findById(booking.unit).select("unitNumber").lean(),
    categorySchema.findById(booking.category).select("name").lean(),
  ]);
  sendBookingPaymentReceiptEmail({
    booking,
    unit: unitDoc,
    category: catDoc,
    payment: paymentDoc,
  }).catch(() => {});

  return res.status(200).json({
    success: true,
    message: "Booking marked as paid and confirmed",
    booking,
  });
});

module.exports = { markBookingPaid };
