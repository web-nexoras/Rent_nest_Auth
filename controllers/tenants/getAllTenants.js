const { asyncHandler } = require("../../middlewares/asyncHandler");
const authSchema = require("../../models/authSchema");
const bookingSchema = require("../../models/bookingSchema");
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
      .populate("assignedUnit", "unitNumber floor rentAmount sizeSqft bedrooms")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    authSchema.countDocuments(filter),
  ]);

  // Attach each user's latest selected/booked unit so Admin sees which unit they booked
  const userIds = tenantsRaw.map((t) => t._id);
  const userEmails = tenantsRaw.map((t) => String(t.email || "").toLowerCase()).filter(Boolean);

  const bookings =
    userIds.length > 0
      ? await bookingSchema
          .find({
            $or: [{ user: { $in: userIds } }, { "guest.email": { $in: userEmails } }],
          })
          .populate("unit", "unitNumber floor rentAmount sizeSqft bedrooms")
          .populate("category", "name slug")
          .select("code user guest.email unit category checkIn checkOut nights status paymentStatus pricing.total createdAt")
          .sort({ createdAt: -1 })
          .lean()
      : [];

  const bookingByUserId = new Map();
  const bookingByEmail = new Map();
  for (const b of bookings) {
    if (b.user && !bookingByUserId.has(String(b.user))) {
      bookingByUserId.set(String(b.user), b);
    }
    const email = String(b.guest?.email || "").toLowerCase();
    if (email && !bookingByEmail.has(email)) {
      bookingByEmail.set(email, b);
    }
  }

  const tenants = tenantsRaw.map((t) => {
    const latestBooking =
      bookingByUserId.get(String(t._id)) ||
      bookingByEmail.get(String(t.email || "").toLowerCase()) ||
      null;
    return {
      ...t,
      latestBooking,
    };
  });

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
