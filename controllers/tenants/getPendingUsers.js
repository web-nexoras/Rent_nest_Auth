const { asyncHandler } = require("../../middlewares/asyncHandler");
const authSchema = require("../../models/authSchema");
const { getRequestedUnit } = require("../../helpers/tenants/requestedUnit");

const getPendingUsers = asyncHandler(async (req, res) => {
  const pendingRaw = await authSchema
    .find({ role: "tenant", approvalStatus: "pending" })
    .select("name email phone occupation presentAddress createdAt")
    .sort({ createdAt: 1 })
    .lean();

  // Attach each user's latest live selected/booked unit so Admin sees which
  // unit they booked. Rejected/cancelled/expired bookings are excluded.
  const pendingUsers = await Promise.all(
    pendingRaw.map(async (u) => {
      const latestBooking = await getRequestedUnit(u._id, u.email);
      return { ...u, latestBooking };
    }),
  );

  return res.status(200).json({
    success: true,
    count: pendingUsers.length,
    pendingUsers,
  });
});

module.exports = { getPendingUsers };
