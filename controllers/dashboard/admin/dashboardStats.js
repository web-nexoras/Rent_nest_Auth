const { asyncHandler } = require("../../../middlewares/asyncHandler");
const unitSchema = require("../../../models/unitSchema");
const unitNightSchema = require("../../../models/unitNightSchema");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const maintenanceSchema = require("../../../models/maintenanceSchema");
const { getOrInitProperty } = require("../../../helpers/property/propertyService");
const { getTodayInTimezone } = require("../../../helpers/booking/dates");
const { getBookingAnalytics, getNextNMonths } = require("../../../helpers/booking/bookingStats");

/**
 * Admin dashboard analytics built cleanly on Unit, UnitNight, Booking, and BookingPayment.
 */
const getAdminDashboardStats = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  const tz = property.timezone || "Asia/Dhaka";
  const today = getTodayInTimezone(tz);
  const currentMonth = today.slice(0, 7);
  const nextMonths = getNextNMonths(currentMonth, 6);

  const [
    allUnits,
    todayNights,
    checkedInToday,
    pendingMaintenanceCount,
    pendingHoldBuckets,
    bookingStats,
  ] = await Promise.all([
    unitSchema.find({}).select("_id isBookable").lean(),
    unitNightSchema
      .find({ date: today })
      .populate("booking", "status")
      .lean(),
    bookingSchema.countDocuments({ status: "checked_in" }),
    maintenanceSchema.countDocuments({ status: "pending" }),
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

  const nightByUnit = new Map(todayNights.map((n) => [String(n.unit), n]));
  let availableUnits = 0;
  let heldUnits = 0;
  let bookedUnits = 0;
  let inStayUnits = 0;
  let maintenanceUnits = 0;

  for (const unit of allUnits) {
    const night = nightByUnit.get(String(unit._id));
    if (!unit.isBookable || night?.kind === "block") {
      maintenanceUnits += 1;
    } else if (night?.kind === "booking") {
      const st = night.booking?.status;
      if (st === "checked_in") inStayUnits += 1;
      else if (st === "confirmed") bookedUnits += 1;
      else if (st === "approved" || st === "pending") heldUnits += 1;
      else availableUnits += 1;
    } else {
      availableUnits += 1;
    }
  }

  const totalUnits = allUnits.length;
  const occupiedUnits = Math.max(inStayUnits, checkedInToday) + bookedUnits;

  const monthlyRevenueMap = new Map(
    (bookingStats.monthlyRevenue || []).map((r) => [r.month, r]),
  );
  const pendingMap = new Map(pendingHoldBuckets.map((r) => [r._id, Number(r.total || 0)]));
  const revenueMonths = Array.from(
    new Set([...(bookingStats.monthlyRevenue || []).map((r) => r.month), ...nextMonths]),
  ).sort();

  const revenueTrend = revenueMonths.map((month) => {
    const row = monthlyRevenueMap.get(month);
    const collected = Number(row?.collected || 0);
    const pending = Number(pendingMap.get(month) || 0);
    return {
      month,
      collected,
      pending,
      total: collected,
      count: Number(row?.count || 0),
    };
  });

  return res.status(200).json({
    success: true,
    month: currentMonth,
    today,
    stats: {
      totalUnits,
      availableUnits,
      heldUnits,
      bookedUnits,
      inStayUnits,
      maintenanceUnits,
      occupiedUnits,
      vacantUnits: availableUnits,
      thisMonthCollection: bookingStats.bookingRevenueThisMonth,
      bookingRevenueTotal: bookingStats.bookingRevenueTotal,
      pendingMaintenanceCount,
      revenueTrend,
      dailyRevenue: bookingStats.dailyRevenue,
      monthlyRevenue: bookingStats.monthlyRevenue,
    },
    bookingStats,
  });
});

module.exports = { getAdminDashboardStats };
