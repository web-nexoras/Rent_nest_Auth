const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  getClientBaseUrl,
  buildBookingRedirectUrl,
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
      buildBookingRedirectUrl({
        clientUrl,
        code,
        params: {
          payment: "error",
          reason: result.reason || "verification_failed",
        },
      }),
    );
  }

  return res.redirect(
    buildBookingRedirectUrl({
      clientUrl,
      code,
      params: {
        payment: result.outcome === "refund_due" ? "refund_due" : "success",
      },
    }),
  );
});

module.exports = { bookingSslSuccess };
