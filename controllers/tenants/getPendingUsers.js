const { asyncHandler } = require("../../middlewares/asyncHandler");
const authSchema = require("../../models/authSchema");
const bookingSchema = require("../../models/bookingSchema");

const getPendingUsers = asyncHandler(async (req, res) => {
  const pendingRaw = await authSchema
    .find({ role: "tenant", approvalStatus: "pending" })
    .select("name email phone occupation presentAddress createdAt")
    .sort({ createdAt: 1 })
    .lean();

  const userIds = pendingRaw.map((u) => u._id);
  const emails = pendingRaw.map((u) => String(u.email || "").toLowerCase()).filter(Boolean);

  const bookings =
    userIds.length > 0
      ? await bookingSchema
          .find({
            $or: [{ user: { $in: userIds } }, { "guest.email": { $in: emails } }],
          })
          .populate("unit", "unitNumber floor rentAmount sizeSqft bedrooms")
          .populate("category", "name slug")
          .select("code user guest.email unit category checkIn checkOut nights status paymentStatus pricing.total createdAt")
          .sort({ createdAt: -1 })
          .lean()
      : [];

  const byUser = new Map();
  const byEmail = new Map();
  for (const b of bookings) {
    if (b.user && !byUser.has(String(b.user))) byUser.set(String(b.user), b);
    const em = String(b.guest?.email || "").toLowerCase();
    if (em && !byEmail.has(em)) byEmail.set(em, b);
  }

  const pendingUsers = pendingRaw.map((u) => ({
    ...u,
    latestBooking: byUser.get(String(u._id)) || byEmail.get(String(u.email || "").toLowerCase()) || null,
  }));

  return res.status(200).json({
    success: true,
    count: pendingUsers.length,
    pendingUsers,
  });
});

module.exports = { getPendingUsers };
