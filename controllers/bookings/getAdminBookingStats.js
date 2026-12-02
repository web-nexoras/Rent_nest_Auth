const { asyncHandler } = require("../../middlewares/asyncHandler");
const { isValidDateStr } = require("../../helpers/booking/dates");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getBookingAnalytics } = require("../../helpers/booking/bookingStats");

// GET /api/v1/admin/bookings/stats
const getAdminBookingStats = asyncHandler(async (req, res) => {
  await expireStaleBookings();
  const { from, to } = req.query;
  if ((from && !isValidDateStr(from)) || (to && !isValidDateStr(to))) {
    return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
  }
  const stats = await getBookingAnalytics({ from, to });
  return res.status(200).json({ success: true, stats });
});

module.exports = { getAdminBookingStats };
