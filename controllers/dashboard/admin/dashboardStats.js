const { asyncHandler } = require("../../../middlewares/asyncHandler");
const authSchema = require("../../../models/authSchema");
const unitSchema = require("../../../models/unitSchema");
const paymentSchema = require("../../../models/paymentSchema");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const maintenanceSchema = require("../../../models/maintenanceSchema");
const { getCurrentMonth } = require("../../../helpers/month");
const { getBookingAnalytics } = require("../../../helpers/booking/bookingStats");

function getLastNMonths(currentMonth, count = 6) {
  const [y, m] = currentMonth.split("-").map(Number);
  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const yy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    months.push(`${yy}-${mm}`);
  }
  return months;
}

// Aggregate building occupancy, monthly revenue, 10th-of-month overdue metrics, and booking stats
const getAdminDashboardStats = asyncHandler(async (req, res) => {
  const currentMonth = getCurrentMonth();
  const now = new Date();
  const dayOfMonth = now.getDate();
  const isPast10th = dayOfMonth > 10;
  const last6Months = getLastNMonths(currentMonth, 6);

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
    unitSchema.find({ status: "occupied" }).select("rentAmount").lean(),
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

  const monthBuckets = new Map(
    last6Months.map((m) => [m, { month: m, collected: 0, pending: 0, total: 0, count: 0 }]),
  );

  for (const row of rentCollectedRows) {
    const bucket = monthBuckets.get(row._id);
    if (bucket) {
      bucket.collected += Number(row.total || 0);
      bucket.total += Number(row.total || 0);
      bucket.count += Number(row.count || 0);
    }
  }
  for (const row of bookingCollectedRows) {
    const bucket = monthBuckets.get(row._id);
    if (bucket) {
      bucket.collected += Number(row.total || 0);
      bucket.total += Number(row.total || 0);
      bucket.count += Number(row.count || 0);
    }
  }
  for (const row of rentPendingRows) {
    const bucket = monthBuckets.get(row._id);
    if (bucket) bucket.pending += Number(row.total || 0);
  }
  for (const row of bookingPendingRows) {
    const bucket = monthBuckets.get(row._id);
    if (bucket) bucket.pending += Number(row.total || 0);
  }

  const revenueTrend = Array.from(monthBuckets.values());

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
