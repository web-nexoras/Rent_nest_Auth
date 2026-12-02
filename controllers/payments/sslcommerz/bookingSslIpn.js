const bookingSchema = require("../../../models/bookingSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  findBookingPaymentFromData,
  processBookingPaymentSuccess,
} = require("../../../helpers/sslcommerz/bookingPaymentService");

// POST /api/v1/payments/booking/ipn (dedicated IPN endpoint — returns JSON, never redirects)
const bookingSslIpn = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const gatewayStatus = String(data.status || "").trim().toUpperCase();

  if (gatewayStatus === "FAILED" || gatewayStatus === "CANCELLED") {
    const payment = await findBookingPaymentFromData(data);
    if (!payment) {
      return res.status(404).json({ success: false, message: "Booking payment not found" });
    }
    if (payment.status === "initiated") {
      payment.status = gatewayStatus === "CANCELLED" ? "cancelled" : "failed";
      await payment.save();
      const booking = await bookingSchema.findById(payment.booking);
      if (booking && booking.status === "approved") {
        booking.paymentStatus = gatewayStatus === "CANCELLED" ? "unpaid" : "failed";
        await booking.save();
      }
    }
    return res.status(200).json({ success: true, status: payment.status });
  }

  const result = await processBookingPaymentSuccess({ data });
  if (!result.ok) {
    return res.status(result.statusCode || 400).json({
      success: false,
      message: result.reason || "Payment validation failed",
    });
  }

  return res.status(200).json({
    success: true,
    alreadyProcessed: Boolean(result.alreadyProcessed),
    outcome: result.outcome,
    bookingCode: result.booking?.code,
    bookingStatus: result.booking?.status,
    paymentStatus: result.booking?.paymentStatus,
  });
});

module.exports = { bookingSslIpn };
