const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { getClientBaseUrl } = require("../../../helpers/sslcommerz/bookingPaymentService");
const { findPaymentFromCallback } = require("../../../helpers/sslcommerz/rentPaymentService");
const { invalidateCache } = require("../../../middlewares/redisCache");

const sslPaymentCancel = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const payment = await findPaymentFromCallback(data);
  const clientUrl = getClientBaseUrl();

  if (payment && payment.status === "pending") {
    await payment.deleteOne();
    await invalidateCache("admin", "units", "payments", "tenant");
  }

  return res.redirect(`${clientUrl}/tenant/payments?ssl=cancelled`);
});

module.exports = { sslPaymentCancel };
