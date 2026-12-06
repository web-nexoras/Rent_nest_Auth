const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const contactMessageSchema = require("../../models/contactMessageSchema");
const { getOrInitProperty } = require("../property/propertyService");
const { getTodayInTimezone, addDays, diffNights } = require("./dates");

const getNextNMonths = (startMonth, count = 6) => {
  const [y, m] = startMonth.split("-").map(Number);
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
};

const getPastNMonths = (currentMonth, count = 6) => {
  const [y, m] = currentMonth.split("-").map(Number);
  const months = [];
  let yy = y;
  let mm = m - (count - 1);
  while (mm <= 0) {
    yy -= 1;
    mm += 12;
  }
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
};

const getBookingAnalytics = async ({ from, to } = {}) => {
  const property = await getOrInitProperty();
  const tz = property.timezone || "Asia/Dhaka";
  const today = getTodayInTimezone(tz);
  const windowFrom = from || today;
  const windowTo = to || addDays(windowFrom, 29);
  const windowDays = Math.max(1, (diffNights(windowFrom, windowTo) ?? 29) + 1);
  const currentMonthPrefix = today.slice(0, 7);
  const past6Months = getPastNMonths(currentMonthPrefix, 6);
  const next7DaysEnd = addDays(today, 7);
  const past14DaysStart = addDays(today, -13);

  const [
    statusCountsRaw,
    bookableUnitsCount,
    occupiedNightsInWindow,
    revenueTotalRaw,
    revenueThisMonthRaw,
    dailyPaymentRows,
    monthlyPaymentRows,
    refundDueRaw,
    todayCheckIns,
    todayCheckOuts,
    upcomingCheckIns,
    upcomingCheckOuts,
    categoryBreakdownRaw,
    newContactMessagesCount,
  ] = await Promise.all([
    bookingSchema.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    unitSchema.countDocuments({ isBookable: true }),
    unitNightSchema.countDocuments({
      kind: "booking",
      date: { $gte: windowFrom, $lte: windowTo },
    }),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      {
        $addFields: {
          paidMonth: {
            $dateToString: {
              format: "%Y-%m",
              date: { $ifNull: ["$paidAt", "$createdAt"] },
              timezone: tz,
            },
          },
        },
      },
      { $match: { paidMonth: currentMonthPrefix } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m-%d",
              date: { $ifNull: ["$paidAt", "$createdAt"] },
              timezone: tz,
            },
          },
          collected: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
      { $match: { _id: { $gte: past14DaysStart, $lte: today } } },
      { $sort: { _id: 1 } },
    ]),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m",
              date: { $ifNull: ["$paidAt", "$createdAt"] },
              timezone: tz,
            },
          },
          collected: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    bookingSchema.aggregate([
      { $match: { paymentStatus: "refund_due" } },
      { $group: { _id: null, total: { $sum: "$pricing.total" }, count: { $sum: 1 } } },
    ]),
    bookingSchema.countDocuments({
      checkIn: today,
      status: { $in: ["confirmed", "checked_in"] },
    }),
    bookingSchema.countDocuments({
      checkOut: today,
      status: { $in: ["confirmed", "checked_in"] },
    }),
    bookingSchema
      .find({
        checkIn: { $gte: today, $lte: next7DaysEnd },
        status: { $in: ["approved", "confirmed"] },
      })
      .select("code unitNumber guest.name checkIn checkOut nights status paymentStatus pricing.total")
      .sort({ checkIn: 1 })
      .limit(10)
      .lean(),
    bookingSchema
      .find({
        checkOut: { $gte: today, $lte: next7DaysEnd },
        status: { $in: ["confirmed", "checked_in"] },
      })
      .select("code unitNumber guest.name checkIn checkOut nights status paymentStatus pricing.total")
      .sort({ checkOut: 1 })
      .limit(10)
      .lean(),
    bookingSchema.aggregate([
      {
        $match: {
          status: { $in: ["confirmed", "checked_in", "completed"] },
        },
      },
      {
        $group: {
          _id: "$category",
          bookingsCount: { $sum: 1 },
          totalNights: { $sum: "$nights" },
          revenue: { $sum: "$pricing.total" },
        },
      },
      {
        $lookup: {
          from: "categories",
          localField: "_id",
          foreignField: "_id",
          as: "category",
        },
      },
      { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
      {
        $project: {
          categoryId: "$_id",
          name: "$category.name",
          slug: "$category.slug",
          bookingsCount: 1,
          totalNights: 1,
          revenue: 1,
        },
      },
      { $sort: { revenue: -1 } },
    ]),
    contactMessageSchema.countDocuments({ status: "new" }),
  ]);

  const byStatus = {
    pending: 0,
    approved: 0,
    confirmed: 0,
    checked_in: 0,
    completed: 0,
    rejected: 0,
    cancelled: 0,
    expired: 0,
  };
  let totalBookings = 0;
  for (const row of statusCountsRaw) {
    if (row._id in byStatus) byStatus[row._id] = row.count;
    totalBookings += row.count;
  }

  const capacityNights = bookableUnitsCount * windowDays;
  const occupancyRatePercent =
    capacityNights > 0
      ? Number(((occupiedNightsInWindow / capacityNights) * 100).toFixed(2))
      : 0;

  const monthlyMap = new Map(monthlyPaymentRows.map((r) => [r._id, r]));
  const monthlyRevenue = past6Months.map((month) => {
    const row = monthlyMap.get(month);
    return {
      month,
      collected: Number(row?.collected || 0),
      total: Number(row?.collected || 0),
      count: Number(row?.count || 0),
    };
  });

  const dailyRevenue = dailyPaymentRows.map((r) => ({
    date: r._id,
    collected: Number(r.collected || 0),
    count: Number(r.count || 0),
  }));

  return {
    today,
    window: { from: windowFrom, to: windowTo, days: windowDays },
    totalBookings,
    byStatus,
    bookableUnitsCount,
    occupiedNightsInWindow,
    occupancyRatePercent,
    bookingRevenueTotal: revenueTotalRaw[0]?.total || 0,
    paidTransactionsCount: revenueTotalRaw[0]?.count || 0,
    bookingRevenueThisMonth: revenueThisMonthRaw[0]?.total || 0,
    confirmedThisMonthCount: revenueThisMonthRaw[0]?.count || 0,
    dailyRevenue,
    monthlyRevenue,
    refundDueCount: refundDueRaw[0]?.count || 0,
    refundDueAmount: refundDueRaw[0]?.total || 0,
    todayCheckIns,
    todayCheckOuts,
    upcomingCheckIns,
    upcomingCheckOuts,
    newContactMessagesCount,
    categoryBreakdown: categoryBreakdownRaw,
  };
};

module.exports = { getBookingAnalytics, getNextNMonths, getPastNMonths };
