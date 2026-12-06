const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  findPaymentFromCallback,
  verifyAndSettleRentPayment,
} = require("../../../helpers/sslcommerz/rentPaymentService");
const { invalidateCache } = require("../../../middlewares/redisCache");

// Dedicated IPN handler for rent payments (JSON response, never redirects)
const sslPaymentIpn = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const gatewayStatus = String(data.status || "").trim().toUpperCase();

  if (gatewayStatus === "FAILED" || gatewayStatus === "CANCELLED") {
    const payment = await findPaymentFromCallback(data);
    if (!payment) {
      return res.status(404).json({ success: false, message: "Payment record not found" });
    }
    const tranId = String(data.tran_id || data.transactionId || "").trim();
    if (
      payment.status === "pending" &&
      payment.paymentMethod === "SSLCommerz" &&
      tranId &&
      payment.transactionId === tranId
    ) {
      payment.status = "rejected";
      await payment.save();
      await invalidateCache("admin", "units", "payments", "tenant");
    }
    return res.status(200).json({ success: true, status: payment.status });
  }

  const result = await verifyAndSettleRentPayment({ data });
  if (!result.ok) {
    return res.status(result.statusCode || 400).json({
      success: false,
      message: result.reason || "Payment validation failed",
    });
  }

  return res.status(200).json({
    success: true,
    alreadyProcessed: Boolean(result.alreadyProcessed),
    paymentId: result.payment._id,
    status: result.payment.status,
  });
});

module.exports = { sslPaymentIpn };
