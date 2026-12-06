const crypto = require("node:crypto");
const mongoose = require("mongoose");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { initSslSession, getServerOrigin } = require("../../../helpers/sslcommerz/sslCommerzService");
const { getOrInitProperty } = require("../../../helpers/property/propertyService");
const { expireStaleBookings } = require("../../../helpers/booking/expireBookings");
const {
  verifyGuestBookingAccess,
  EXTENDABLE_STATUSES,
  confirmBookingExtension,
} = require("../../../helpers/booking/extensionService");

// POST /api/v1/public/bookings/:code/extensions/:extensionId/pay
const initBookingExtensionSslPayment = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const code = String(req.params.code || "").trim().toUpperCase();
  const { extensionId } = req.params;

  if (!code || !mongoose.isValidObjectId(extensionId)) {
    return res.status(400).json({
      success: false,
      message: "Valid booking code and extensionId are required",
    });
  }

  const booking = await bookingSchema
    .findOne({ code })
    .populate("unit", "unitNumber floor")
    .populate("category", "name");

  if (!booking || !verifyGuestBookingAccess(booking, req)) {
    return res.status(404).json({
      success: false,
      message: "Booking not found or contact details do not match",
    });
  }

  if (!EXTENDABLE_STATUSES.has(booking.status)) {
    return res.status(409).json({
      success: false,
      message: `Cannot pay extension for booking in '${booking.status}' status`,
    });
  }

  const ext = booking.extensions.id(extensionId);
  if (!ext) {
    return res.status(404).json({ success: false, message: "Stay extension not found" });
  }

  if (ext.status !== "pending_payment") {
    return res.status(409).json({
      success: false,
      message: `Extension payment cannot be initiated in '${ext.status}' status`,
    });
  }

  if (ext.expiresAt && ext.expiresAt <= new Date()) {
    return res.status(409).json({
      success: false,
      message: "Extension payment hold has expired",
    });
  }

  const property = await getOrInitProperty();
  if (!property?.payments?.onlineEnabled) {
    const offlineInstructions =
      property?.payments?.offlineInstructions ||
      "Online payment is currently disabled. Please settle payment using property offline instructions.";
    return res.status(409).json({
      success: false,
      message: offlineInstructions,
      offlineInstructions,
    });
  }

  const amount = Math.round(Number(ext.amountDue || 0));
  if (!Number.isFinite(amount) || amount < 0) {
    return res.status(400).json({ success: false, message: "Extension amount is invalid" });
  }

  if (amount === 0) {
    const confirmed = await confirmBookingExtension({
      bookingId: booking._id,
      extensionId: ext._id,
      actor: "guest",
      note: "Zero balance due",
    });
    return res.status(200).json({
      success: true,
      message: "Extension confirmed with zero amount due",
      amount: 0,
      extension: confirmed.extension,
      booking: confirmed.booking,
    });
  }

  const currency = property.currency || booking.pricing?.currency || "BDT";
  const tranId = `RNE-${booking.code}-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(2)
    .toString("hex")
    .toUpperCase()}`;

  const payment = await bookingPaymentSchema.create({
    property: booking.property,
    booking: booking._id,
    extensionId: ext._id,
    tranId,
    amount,
    currency,
    method: "SSLCommerz",
    status: "initiated",
  });

  ext.paymentId = payment._id;
  await booking.save();

  const baseUrl = process.env.BASE_URL || "/api/v1";
  const serverOrigin = getServerOrigin(req);

  const sslPayload = {
    total_amount: amount,
    currency,
    tran_id: tranId,
    success_url: `${serverOrigin}${baseUrl}/payments/booking/success`,
    fail_url: `${serverOrigin}${baseUrl}/payments/booking/fail`,
    cancel_url: `${serverOrigin}${baseUrl}/payments/booking/cancel`,
    ipn_url: `${serverOrigin}${baseUrl}/payments/booking/ipn`,
    shipping_method: "NO",
    product_name: `Extension ${booking.code} - Unit ${booking.unit?.unitNumber || ""}`,
    product_category: booking.category?.name || "Accommodation",
    product_profile: "non-physical-goods",
    cus_name: booking.guest.name,
    cus_email: booking.guest.email,
    cus_add1: property?.contact?.address || property?.contact?.city || "N/A",
    cus_city: property?.contact?.city || property?.contact?.country || "N/A",
    cus_country: booking.guest.country || property?.contact?.country || "Bangladesh",
    cus_phone: booking.guest.phone,
    value_a: String(payment._id),
    value_b: booking.code,
    value_c: String(ext._id),
  };

  try {
    const sslResponse = await initSslSession(sslPayload);
    if (sslResponse?.status === "SUCCESS" && sslResponse?.GatewayPageURL) {
      return res.status(200).json({
        success: true,
        message: "SSLCommerz extension payment session initialized",
        gatewayUrl: sslResponse.GatewayPageURL,
        tranId,
        amount,
        currency,
        bookingCode: booking.code,
        extensionId: String(ext._id),
        paymentId: payment._id,
      });
    }
  } catch (err) {
    console.warn("SSLCommerz extension init error:", err.message);
  }

  return res.status(502).json({
    success: false,
    message: "Unable to initialize SSLCommerz extension payment session",
  });
});

module.exports = { initBookingExtensionSslPayment };
