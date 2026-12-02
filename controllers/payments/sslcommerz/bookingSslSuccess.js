const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  getClientBaseUrl,
  processBookingPaymentSuccess,
} = require("../../../helpers/sslcommerz/bookingPaymentService");

// GET/POST /api/v1/payments/booking/success
const bookingSslSuccess = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const clientUrl = getClientBaseUrl();
  const result = await processBookingPaymentSuccess({ data });

  const code = result.booking?.code || data.value_b || "";
  if (!result.ok) {
    return res.redirect(
      `${clientUrl}/bookings/${encodeURIComponent(code)}?payment=error&reason=${encodeURIComponent(result.reason || "verification_failed")}`,
    );
  }

  return res.redirect(
    `${clientUrl}/bookings/${encodeURIComponent(code)}?payment=${result.outcome === "refund_due" ? "refund_due" : "success"}`,
  );
});

module.exports = { bookingSslSuccess };
