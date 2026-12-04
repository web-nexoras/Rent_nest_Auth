const { asyncHandler } = require("../../middlewares/asyncHandler");
const authSchema = require("../../models/authSchema");
const { getRequestedUnit } = require("../../helpers/tenants/requestedUnit");
const { parsePagination } = require("../../helpers/pagination");

const getAllTenants = asyncHandler(async (req, res) => {
  const { status, search } = req.query;
  const { page, limit, skip } = parsePagination(req.query);

  const filter = {
    role: "tenant",
  };

  if (status) {
    if (!["pending", "approved", "rejected"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid approval status",
      });
    }

    filter.approvalStatus = status;
  }

  if (typeof search === "string" && search.trim()) {
    const term = search.trim();
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: escaped, $options: "i" } },
      { email: { $regex: escaped, $options: "i" } },
      { phone: { $regex: escaped, $options: "i" } },
      { nidNumber: { $regex: escaped, $options: "i" } },
    ];
  }

  const [tenantsRaw, total] = await Promise.all([
    authSchema
      .find(filter)
      .select(
        "name email phone approvalStatus isActive isVerified assignedUnit nidNumber occupation presentAddress permanentAddress profileImage createdAt",
      )
      .populate("assignedUnit", "unitNumber floor rentAmount sizeSqft bedrooms status assignedTenant assignedMonth")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    authSchema.countDocuments(filter),
  ]);

  // Attach each user's latest live selected/booked unit so Admin sees which
  // unit they booked. Rejected/cancelled/expired bookings are excluded.
  const tenants = await Promise.all(
    tenantsRaw.map(async (t) => {
      const latestBooking = await getRequestedUnit(t._id, t.email);
      return { ...t, latestBooking };
    }),
  );

  return res.status(200).json({
    success: true,
    total,
    page,
    limit,
    tenants,
  });
});

module.exports = {
  getAllTenants,
};
