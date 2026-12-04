const { asyncHandler } = require("../../middlewares/asyncHandler");
const paymentSchema = require("../../models/paymentSchema");
const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { parsePagination } = require("../../helpers/pagination");
const { isValidMonth } = require("../../helpers/month");

const getAllPayments = asyncHandler(async (req, res) => {
  const { status, month } = req.query;
  const { page, limit, skip } = parsePagination(req.query);

  const filter = {};

  // Filter by payment status
  if (status) {
    if (!["pending", "verified", "rejected"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment status",
      });
    }

    filter.status = status;
  }

  if (month) {
    if (!isValidMonth(month)) {
      return res.status(400).json({
        success: false,
        message: "Month must be in YYYY-MM format",
      });
    }
    filter.month = month;
  }

  // Also load online SSLCommerz / manual BookingPayments so Admin sees all stay payments in Payment Ledger
  const bookingPaymentFilter = {};
  if (status === "verified") bookingPaymentFilter.status = "paid";
  else if (status === "pending") bookingPaymentFilter.status = "initiated";
  else if (status === "rejected") bookingPaymentFilter.status = { $in: ["failed", "cancelled", "refund_due"] };

  const [payments, total, bookingPayments] = await Promise.all([
    paymentSchema
      .find(filter)
      .populate("tenant", "name email phone")
      .populate("unit", "unitNumber floor")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    paymentSchema.countDocuments(filter),
    bookingPaymentSchema
      .find(bookingPaymentFilter)
      .populate({
        path: "booking",
        select: "code guest checkIn checkOut nights unit status paymentStatus",
        populate: { path: "unit", select: "unitNumber floor" },
      })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
  ]);

  return res.status(200).json({
    success: true,
    total,
    page,
    limit,
    payments,
    bookingPayments,
  });
});

module.exports = {
  getAllPayments,
};
