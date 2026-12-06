const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { getClientBaseUrl } = require("../../../helpers/sslcommerz/bookingPaymentService");
const { findPaymentFromCallback } = require("../../../helpers/sslcommerz/rentPaymentService");
const { invalidateCache } = require("../../../middlewares/redisCache");

const sslPaymentCancel = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const payment = await findPaymentFromCallback(data);
  const clientUrl = getClientBaseUrl();
  const tranId = String(data.tran_id || data.transactionId || "").trim();

  // Only allow gateway callbacks that present the matching SSLCommerz transactionId on SSLCommerz sessions
  if (
    payment &&
    payment.status === "pending" &&
    payment.paymentMethod === "SSLCommerz" &&
    tranId &&
    payment.transactionId === tranId
  ) {
    await payment.deleteOne();
    await invalidateCache("admin", "units", "payments", "tenant");
  }

  return res.redirect(`${clientUrl}/tenant/payments?ssl=cancelled`);
});

module.exports = { sslPaymentCancel };
