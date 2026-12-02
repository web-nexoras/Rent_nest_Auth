const bookingSchema = require("../../models/bookingSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const contactMessageSchema = require("../../models/contactMessageSchema");
const { getOrInitProperty } = require("../../controllers/property/propertyController");
const { getTodayInTimezone, addDays, diffNights } = require("./dates");

const getBookingAnalytics = async ({ from, to } = {}) => {
  const property = await getOrInitProperty();
  const today = getTodayInTimezone(property.timezone);
  const windowFrom = from || today;
  const windowTo = to || addDays(windowFrom, 29);
  const windowDays = Math.max(1, (diffNights(windowFrom, windowTo) ?? 29) + 1);
  const currentMonthPrefix = today.slice(0, 7);

  const [
    statusCountsRaw,
    bookableUnitsCount,
    occupiedNightsInWindow,
    revenueTotalRaw,
    revenueThisMonthRaw,
    refundDueRaw,
    todayCheckIns,
    todayCheckOuts,
    categoryBreakdownRaw,
    newContactMessagesCount,
  ] = await Promise.all([
    bookingSchema.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    unitSchema.countDocuments({ isBookable: true, assignedTenant: null }),
    unitNightSchema.countDocuments({
      kind: "booking",
      date: { $gte: windowFrom, $lte: windowTo },
    }),
    bookingPaymentSchema.aggregate([
      { $match: { status: "paid" } },
      { $group: { _id: null, total: { $sum: "$amount" }, count: { $sum: 1 } } },
    ]),
    bookingSchema.aggregate([
      {
        $match: {
          status: { $in: ["confirmed", "checked_in", "completed"] },
          checkIn: { $regex: `^${currentMonthPrefix}` },
        },
      },
      { $group: { _id: null, total: { $sum: "$pricing.total" }, count: { $sum: 1 } } },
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
    refundDueCount: refundDueRaw[0]?.count || 0,
    refundDueAmount: refundDueRaw[0]?.total || 0,
    todayCheckIns,
    todayCheckOuts,
    newContactMessagesCount,
    categoryBreakdown: categoryBreakdownRaw,
  };
};

module.exports = { getBookingAnalytics };
