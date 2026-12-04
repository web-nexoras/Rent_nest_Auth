const { asyncHandler } = require("../../../middlewares/asyncHandler");
const authSchema = require("../../../models/authSchema");
const unitSchema = require("../../../models/unitSchema");
const paymentSchema = require("../../../models/paymentSchema");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const maintenanceSchema = require("../../../models/maintenanceSchema");
const { getCurrentMonth } = require("../../../helpers/month");
const { getBookingAnalytics } = require("../../../helpers/booking/bookingStats");

// Build a list of "YYYY-MM" month strings from startMonth to endMonth (inclusive).
const monthsBetween = (startMonth, endMonth) => {
  const [sy, sm] = startMonth.split("-").map(Number);
  const [ey, em] = endMonth.split("-").map(Number);
  const months = [];
  let y = sy;
  let m = sm;
  while (y < ey || (y === ey && m <= em)) {
    months.push(`${y}-${String(m).padStart(2, "0")}`);
    if (m === 12) {
      y += 1;
      m = 1;
    } else {
      m += 1;
    }
  }
  return months;
};

// Build "YYYY-MM" for the current month and the next (count - 1) months
// (forward-looking window starting from now).
function getNextNMonths(currentMonth, count = 6) {
  const [y, m] = currentMonth.split("-").map(Number);
  const months = [];
  let yy = y;
  let mm = m;
  for (let i = 0; i < count; i += 1) {
    months.push(`${yy}-${String(mm).padStart(2, "0")}`);
    if (mm === 12) {
      yy += 1;
      mm = 1;
    } else {
      mm += 1;
    }
  }
  return months;
}

// Aggregate building occupancy, monthly revenue, 10th-of-month overdue metrics, and booking stats
const getAdminDashboardStats = asyncHandler(async (req, res) => {
  const currentMonth = getCurrentMonth();
  const now = new Date();
  const dayOfMonth = now.getDate();
  const isPast10th = dayOfMonth > 10;
  const last6Months = getNextNMonths(currentMonth, 6);
  const windowEnd = last6Months[last6Months.length - 1];

  const [
    totalUnits,
    occupiedUnitsDocs,
    totalTenants,
    pendingApprovals,
    pendingMaintenanceCount,
    collectionResult,
    pendingPaymentCount,
    paidTenantIds,
    rentCollectedRows,
    rentPendingRows,
    bookingCollectedRows,
    bookingPendingRows,
    bookingStats,
  ] = await Promise.all([
    unitSchema.countDocuments({}),
    unitSchema.find({ status: "occupied" }).select("rentAmount assignedMonth assignedTenant").lean(),
    authSchema.countDocuments({ role: "tenant", approvalStatus: "approved" }),
    authSchema.countDocuments({ role: "tenant", approvalStatus: "pending" }),
    maintenanceSchema.countDocuments({ status: "pending" }),
    paymentSchema.aggregate([
      { $match: { month: currentMonth, status: "verified" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    paymentSchema.countDocuments({ month: currentMonth, status: "pending" }),
    paymentSchema.distinct("tenant", {
      month: currentMonth,
      status: { $in: ["pending", "verified"] },
    }),
    paymentSchema.aggregate([
      { $match: { status: "verified", month: { $in: last6Months } } },
      { $group: { _id: "$month", total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    paymentSchema.aggregate([
      { $match: { status: "pending", month: { $in: last6Months } } },
      { $group: { _id: "$month", total: { $sum: "$amount" } } },
    ]),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m",
              date: { $ifNull: ["$paidAt", "$createdAt"] },
              timezone: "Asia/Dhaka",
            },
          },
          total: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
    ]),
    bookingSchema.aggregate([
      {
        $match: {
          status: { $in: ["pending", "approved"] },
          paymentStatus: { $in: ["unpaid", "pending", "failed"] },
        },
      },
      {
        $group: {
          _id: { $substr: ["$checkIn", 0, 7] },
          total: { $sum: "$pricing.total" },
        },
      },
    ]),
    getBookingAnalytics(),
  ]);

  // ---- Revenue buckets (6-month forward window starting from current month) ----
  const monthBuckets = new Map(
    last6Months.map((m) => [m, { month: m, collected: 0, pending: 0, total: 0, count: 0 }]),
  );

  const ensureBucket = (month) => {
    if (!monthBuckets.has(month)) {
      monthBuckets.set(month, { month, collected: 0, pending: 0, total: 0, count: 0 });
    }
    return monthBuckets.get(month);
  };

  for (const row of rentCollectedRows) {
    const bucket = ensureBucket(row._id);
    if (bucket) {
      bucket.collected += Number(row.total || 0);
      bucket.total += Number(row.total || 0);
      bucket.count += Number(row.count || 0);
    }
  }
  for (const row of bookingCollectedRows) {
    const bucket = ensureBucket(row._id);
    if (bucket) {
      bucket.collected += Number(row.total || 0);
      bucket.total += Number(row.total || 0);
      bucket.count += Number(row.count || 0);
    }
  }
  for (const row of rentPendingRows) {
    const bucket = ensureBucket(row._id);
    if (bucket) bucket.pending += Number(row.total || 0);
  }
  for (const row of bookingPendingRows) {
    const bucket = ensureBucket(row._id);
    if (bucket) bucket.pending += Number(row.total || 0);
  }

  // ---- B3: pending also includes billed-but-unpaid rent for each occupied unit
  // from assignedMonth through the end of the 6-month forward window. A month
  // counts as unpaid when no verified/pending rent payment exists for that
  // tenant/unit/month. ----
  const occupiedWithTenant = occupiedUnitsDocs.filter((u) => u.assignedTenant && u.assignedMonth);
  const tenantIds = occupiedWithTenant.map((u) => String(u.assignedTenant));
  if (tenantIds.length) {
    const paidRent = await paymentSchema.find({
      tenant: { $in: tenantIds },
      status: { $in: ["pending", "verified"] },
      month: { $lte: windowEnd },
    }).select("tenant month").lean();

    const paidKey = new Set();
    for (const p of paidRent) {
      paidKey.add(`${String(p.tenant)}:${p.month}`);
    }

    for (const u of occupiedWithTenant) {
      const tenantId = String(u.assignedTenant);
      const rentAmount = Number(u.rentAmount || 0);
      if (!rentAmount) continue;
      const startMonth = u.assignedMonth;
      for (const month of monthsBetween(startMonth, windowEnd)) {
        if (!paidKey.has(`${tenantId}:${month}`)) {
          const bucket = ensureBucket(month);
          if (bucket) bucket.pending += rentAmount;
        }
      }
    }
  }

  const revenueTrend = Array.from(monthBuckets.values()).sort(
    (a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0),
  );

  const occupiedUnits = occupiedUnitsDocs.length;
  const expectedMonthlyRevenue = occupiedUnitsDocs.reduce(
    (sum, u) => sum + Number(u.rentAmount || 0),
    0,
  );

  const unpaidTenantsCount = await authSchema.countDocuments({
    role: "tenant",
    approvalStatus: "approved",
    isActive: true,
    assignedUnit: { $ne: null },
    _id: { $nin: paidTenantIds },
  });

  const thisMonthCollection = collectionResult[0]?.total || 0;
  const paidUnitsCount = collectionResult[0]?.count || 0;

  return res.status(200).json({
    success: true,
    month: currentMonth,
    dayOfMonth,
    isPast10th,
    stats: {
      totalUnits,
      occupiedUnits,
      vacantUnits: Math.max(0, totalUnits - occupiedUnits),
      paidUnitsCount,
      pendingPaymentCount,
      unpaidUnitsCount: unpaidTenantsCount,
      totalTenants,
      pendingApprovals,
      expectedMonthlyRevenue,
      thisMonthCollection,
      outstandingRevenue: Math.max(0, expectedMonthlyRevenue - thisMonthCollection),
      overdueTenantsCount: unpaidTenantsCount,
      strictOverdueCount: isPast10th ? unpaidTenantsCount : 0,
      pendingMaintenanceCount,
      revenueTrend,
    },
    bookingStats,
  });
});

module.exports = { getAdminDashboardStats };
