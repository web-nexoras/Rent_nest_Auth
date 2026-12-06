const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getAccountStaySummary } = require("../../helpers/booking/stayService");

/**
 * GET /api/v1/account/stay
 * Authenticated customer's grouped stays (current, upcoming, past) + feature gates.
 */
const getAccountStay = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  await expireStaleBookings();

  const summary = await getAccountStaySummary({
    userId: req.user._id,
    email: req.user.email,
  });

  return res.status(200).json({
    success: true,
    ...summary,
  });
});

module.exports = { getAccountStay };
