const bookingPaymentSchema = require("../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { parsePagination } = require("../../helpers/pagination");

/**
 * GET /api/v1/admin/booking-payments
 * Lists BookingPayment records for Admin Payments management.
 */
const getAdminBookingPayments = asyncHandler(async (req, res) => {
  const { status, method } = req.query;
  const { page, limit, skip } = parsePagination(req.query);

  const filter = {};
  if (status) {
    if (!["initiated", "paid", "failed", "cancelled", "refund_due", "refunded"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking payment status",
      });
    }
    filter.status = status;
  }

  if (typeof method === "string" && method.trim()) {
    filter.method = method.trim();
  }

  const [payments, total] = await Promise.all([
    bookingPaymentSchema
      .find(filter)
      .populate({
        path: "booking",
        select: "code guest checkIn checkOut nights unit status paymentStatus pricing.total",
        populate: { path: "unit", select: "unitNumber floor" },
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    bookingPaymentSchema.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit) || 1,
    payments,
  });
});

module.exports = { getAdminBookingPayments };
