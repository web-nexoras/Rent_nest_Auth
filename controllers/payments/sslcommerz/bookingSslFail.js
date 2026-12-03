const bookingSchema = require("../../../models/bookingSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  getClientBaseUrl,
  buildBookingRedirectUrl,
  findBookingPaymentFromData,
} = require("../../../helpers/sslcommerz/bookingPaymentService");

// GET/POST /api/v1/payments/booking/fail
const bookingSslFail = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const clientUrl = getClientBaseUrl();
  const payment = await findBookingPaymentFromData(data);
  let code = data.value_b || "";

  if (payment) {
    if (payment.status === "initiated") {
      payment.status = "failed";
      await payment.save();
    }
    const booking = await bookingSchema.findById(payment.booking);
    if (booking) {
      code = booking.code;
      if (booking.status === "approved" && booking.paymentStatus !== "paid") {
        booking.paymentStatus = "failed";
        await booking.save();
      }
    }
  }

  return res.redirect(
    buildBookingRedirectUrl({ clientUrl, code, params: { payment: "failed" } }),
  );
});

module.exports = { bookingSslFail };
