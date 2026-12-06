const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { getClientBaseUrl } = require("../../../helpers/sslcommerz/bookingPaymentService");
const { findPaymentFromCallback } = require("../../../helpers/sslcommerz/rentPaymentService");
const { invalidateCache } = require("../../../middlewares/redisCache");

const sslPaymentFail = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const payment = await findPaymentFromCallback(data);
  const clientUrl = getClientBaseUrl();
  const tranId = String(data.tran_id || data.transactionId || "").trim();

  if (
    payment &&
    payment.status === "pending" &&
    payment.paymentMethod === "SSLCommerz" &&
    tranId &&
    payment.transactionId === tranId
  ) {
    payment.status = "rejected";
    await payment.save();
    await invalidateCache("admin", "units", "payments", "tenant");
  }

  return res.redirect(`${clientUrl}/tenant/payments?ssl=failed`);
});

module.exports = { sslPaymentFail };
