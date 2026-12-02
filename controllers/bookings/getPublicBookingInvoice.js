const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { matchesGuestContact, buildInvoicePayload } = require("../../helpers/booking/bookingUtils");

// GET /api/v1/public/bookings/:code/invoice?email=... or ?phone=...
const getPublicBookingInvoice = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  await expireStaleBookings();

  const code = String(req.params.code || "").trim().toUpperCase();
  const { email, phone, contact } = req.query || {};

  if (!code || (!email && !phone && !contact)) {
    return res.status(400).json({
      success: false,
      message: "Booking code and guest email or phone are required",
    });
  }

  const booking = await bookingSchema
    .findOne({ code })
    .populate("unit", "unitNumber floor floorLevel view")
    .populate("category", "name slug bedrooms bathrooms")
    .lean();

  if (!booking || !matchesGuestContact(booking, { email, phone, contact })) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  const invoice = await buildInvoicePayload(booking);
  return res.status(200).json({ success: true, invoice });
});

module.exports = { getPublicBookingInvoice };
