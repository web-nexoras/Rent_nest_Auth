const crypto = require("node:crypto");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { isDemoModeEnabled, initSslSession } = require("../../../helpers/sslcommerz/sslCommerzService");
const { expireStaleBookings } = require("../../../helpers/booking/expireBookings");

// POST /api/v1/public/bookings/:code/pay
const initBookingSslPayment = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const code = String(req.params.code || "").trim().toUpperCase();
  if (!code) {
    return res.status(400).json({ success: false, message: "Booking code is required" });
  }

  const booking = await bookingSchema
    .findOne({ code })
    .populate("unit", "unitNumber floor")
    .populate("category", "name");

  if (!booking) {
    return res.status(404).json({ success: false, message: "Booking not found" });
  }

  if (booking.status !== "approved") {
    return res.status(409).json({
      success: false,
      message: `Payment can only be initiated for approved bookings (current status: ${booking.status})`,
    });
  }

  if (booking.expiresAt && booking.expiresAt <= new Date()) {
    return res.status(409).json({
      success: false,
      message: "Booking approval hold has expired",
    });
  }

  const amount = Math.round(Number(booking.pricing?.total || 0));
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: "Booking total amount is invalid" });
  }

  const currency = "BDT";
  const tranId = `RNB-${booking.code}-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;

  const payment = await bookingPaymentSchema.create({
    property: booking.property,
    booking: booking._id,
    tranId,
    amount,
    currency,
    method: "SSLCommerz",
    status: "initiated",
  });

  if (booking.paymentStatus !== "paid") {
    booking.paymentStatus = "pending";
    await booking.save();
  }

  const port = process.env.PORT || 5000;
  const baseUrl = process.env.BASE_URL || "/api/v1";
  const serverOrigin = `${req.protocol}://${req.get("host") || `localhost:${port}`}`;

  const sslPayload = {
    total_amount: amount,
    currency,
    tran_id: tranId,
    success_url: `${serverOrigin}${baseUrl}/payments/booking/success`,
    fail_url: `${serverOrigin}${baseUrl}/payments/booking/fail`,
    cancel_url: `${serverOrigin}${baseUrl}/payments/booking/cancel`,
    ipn_url: `${serverOrigin}${baseUrl}/payments/booking/ipn`,
    shipping_method: "NO",
    product_name: `Booking ${booking.code} - Unit ${booking.unit?.unitNumber || ""}`,
    product_category: booking.category?.name || "Accommodation",
    product_profile: "non-physical-goods",
    cus_name: booking.guest.name,
    cus_email: booking.guest.email,
    cus_add1: "Dhaka",
    cus_city: "Dhaka",
    cus_country: booking.guest.country || "Bangladesh",
    cus_phone: booking.guest.phone,
    value_a: String(payment._id),
    value_b: booking.code,
    value_c: String(booking._id),
  };

  try {
    const sslResponse = await initSslSession(sslPayload);
    if (sslResponse?.status === "SUCCESS" && sslResponse?.GatewayPageURL) {
      return res.status(200).json({
        success: true,
        message: "SSLCommerz booking payment session initialized",
        gatewayUrl: sslResponse.GatewayPageURL,
        tranId,
        amount,
        currency,
        bookingCode: booking.code,
        paymentId: payment._id,
      });
    }
  } catch (err) {
    console.warn("SSLCommerz booking init error:", err.message);
  }

  if (isDemoModeEnabled()) {
    const sandboxUrl = `${serverOrigin}${baseUrl}/payments/booking/sandbox-checkout?tran_id=${encodeURIComponent(tranId)}`;
    return res.status(200).json({
      success: true,
      message: "SSLCommerz Demo Sandbox Checkout Ready",
      gatewayUrl: sandboxUrl,
      tranId,
      amount,
      currency,
      bookingCode: booking.code,
      paymentId: payment._id,
      mode: "demo-sandbox",
    });
  }

  payment.status = "failed";
  await payment.save();
  return res.status(502).json({
    success: false,
    message: "Unable to initialize SSLCommerz payment session",
  });
});

module.exports = { initBookingSslPayment };
