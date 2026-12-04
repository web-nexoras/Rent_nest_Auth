const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { signStatusToken } = require("../../helpers/booking/statusToken");

// GET /api/v1/public/my-bookings (authenticated user's own reservations)
const getMyBookings = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  await expireStaleBookings();

  const userEmail = String(req.user?.email || "").trim().toLowerCase();
  const filter = userEmail
    ? { $or: [{ user: req.user._id }, { "guest.email": userEmail }] }
    : { user: req.user._id };

  const bookings = await bookingSchema
    .find(filter)
    .populate("unit", "unitNumber floor floorLevel view images")
    .populate("category", "name slug images bedrooms bathrooms maxGuests")
    .sort({ createdAt: -1 })
    .lean();

  const withTokens = bookings.map((b) => ({
    ...b,
    statusToken: signStatusToken(b.code),
  }));

  return res.status(200).json({
    success: true,
    bookings: withTokens,
  });
});

module.exports = { getMyBookings };
