const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { getClientBaseUrl } = require("../../../helpers/sslcommerz/bookingPaymentService");
const { verifyAndSettleRentPayment } = require("../../../helpers/sslcommerz/rentPaymentService");

// Verify rent payment on SSLCommerz success callback and redirect to tenant receipt
const sslPaymentSuccess = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const clientUrl = getClientBaseUrl();
  const result = await verifyAndSettleRentPayment({ data });

  if (!result.ok) {
    return res.redirect(`${clientUrl}/tenant/payments?ssl=error`);
  }

  const { payment } = result;
  return res.redirect(
    `${clientUrl}/tenant/payments?ssl=success&paymentId=${payment._id}&month=${encodeURIComponent(payment.month)}`,
  );
});

module.exports = { sslPaymentSuccess };
