const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { matchesGuestContact, sanitizeBookingForGuest } = require("../../helpers/booking/bookingUtils");

// POST /api/v1/public/bookings/lookup
const lookupPublicBooking = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const { code, email, phone, contact } = req.body || {};
  const cleanCode = typeof code === "string" ? code.trim().toUpperCase() : "";

  if (!cleanCode || (!email && !phone && !contact)) {
    return res.status(400).json({
      success: false,
      message: "Booking code and guest email or phone are required",
    });
  }

  await expireStaleBookings();

  const booking = await bookingSchema
    .findOne({ code: cleanCode })
    .populate("unit", "unitNumber floor floorLevel view images")
    .populate("category", "name slug images bedrooms bathrooms maxGuests")
    .lean();

  if (!booking || !matchesGuestContact(booking, { email, phone, contact })) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  return res.status(200).json({
    success: true,
    booking: sanitizeBookingForGuest(booking),
  });
});

module.exports = { lookupPublicBooking };
