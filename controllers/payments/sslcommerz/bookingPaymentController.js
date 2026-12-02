const crypto = require("node:crypto");
const bookingSchema = require("../../../models/bookingSchema");
const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const categorySchema = require("../../../models/categorySchema");
const unitSchema = require("../../../models/unitSchema");
const unitNightSchema = require("../../../models/unitNightSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const {
  isDemoModeEnabled,
  initSslSession,
  signDemoToken,
  verifySslGatewayPayload,
} = require("../../../helpers/sslcommerz/sslCommerzService");
const { expireStaleBookings } = require("../../../helpers/booking/expireBookings");
const { enumerateNights } = require("../../../helpers/booking/dates");
const { sendNoticeEmail } = require("../../../helpers/email/mailService");
const { sendBookingPaymentReceiptEmail } = require("../../../helpers/email/bookingEmails");
const { invalidateCache } = require("../../../middlewares/redisCache");

const getClientBaseUrl = () => {
  const first = (process.env.CLIENT_URL || "http://localhost:3000").split(",")[0].trim();
  return first || "http://localhost:3000";
};

const isDuplicateKeyError = (err) => {
  if (!err) return false;
  if (err.code === 11000) return true;
  if (Array.isArray(err.writeErrors) && err.writeErrors.some((w) => w.code === 11000)) return true;
  if (err.name === "MongoBulkWriteError" && err.code === 11000) return true;
  return false;
};

const findBookingPaymentFromData = async (data = {}) => {
  const tranId = data.tran_id || data.tranId;
  const paymentId = data.value_a || data.paymentId;

  if (tranId) {
    const byTran = await bookingPaymentSchema.findOne({ tranId: String(tranId).trim() });
    if (byTran) return byTran;
  }
  if (paymentId) {
    const byId = await bookingPaymentSchema.findById(paymentId);
    if (byId) return byId;
  }
  return null;
};

// Shared idempotent settlement logic for booking success callback and IPN
const processBookingPaymentSuccess = async ({ data = {} }) => {
  const payment = await findBookingPaymentFromData(data);
  if (!payment) {
    return { ok: false, statusCode: 404, reason: "Booking payment record not found" };
  }

  const verification = await verifySslGatewayPayload({
    data,
    expectedTranId: payment.tranId,
    expectedAmount: payment.amount,
    expectedCurrency: payment.currency || "BDT",
  });

  if (!verification.ok) {
    return { ok: false, statusCode: 400, reason: verification.reason, payment };
  }

  const validation = verification.validation;
  const booking = await bookingSchema.findById(payment.booking);
  if (!booking) {
    return { ok: false, statusCode: 404, reason: "Associated booking not found", payment };
  }

  // Idempotent exit if already settled
  if (payment.status === "paid" && ["confirmed", "checked_in", "completed"].includes(booking.status)) {
    return { ok: true, alreadyProcessed: true, outcome: "confirmed", payment, booking };
  }
  if (payment.status === "refund_due" && booking.paymentStatus === "refund_due") {
    return { ok: true, alreadyProcessed: true, outcome: "refund_due", payment, booking };
  }

  const now = new Date();
  await bookingPaymentSchema.findOneAndUpdate(
    { _id: payment._id, status: { $ne: "paid" } },
    {
      $set: {
        status: "paid",
        paidAt: now,
        gateway: {
          valId: validation.val_id || data.val_id,
          bankTranId: validation.bank_tran_id || data.bank_tran_id || payment.tranId,
          cardType: validation.card_type || data.card_type || "SSLCommerz",
          cardIssuer: validation.card_issuer || data.card_issuer || "SSLCommerz",
          storeAmount: Number(validation.store_amount || data.store_amount || payment.amount),
          validationStatus: validation.status,
          raw: validation,
        },
      },
    },
  );

  let outcome = "confirmed";

  if (["approved", "pending"].includes(booking.status)) {
    booking.status = "confirmed";
    booking.paymentStatus = "paid";
    booking.confirmedAt = now;
    booking.approvedAt = booking.approvedAt || now;
    booking.expiresAt = null;
    booking.statusHistory.push({
      status: "confirmed",
      note: `Online payment verified via SSLCommerz (${payment.tranId})`,
      actor: "sslcommerz",
      at: now,
    });
    await booking.save();
  } else if (booking.status === "expired") {
    // Late payment after expiry: re-acquire nights if unit is still free; otherwise mark refund_due
    const unit = await unitSchema.findById(booking.unit).lean();
    const nightsList = enumerateNights(booking.checkIn, booking.checkOut);
    let reacquired = false;

    if (unit && unit.isBookable && !unit.assignedTenant && nightsList.length > 0) {
      const nightDocs = nightsList.map((date) => ({
        property: booking.property,
        unit: booking.unit,
        date,
        booking: booking._id,
        kind: "booking",
      }));

      try {
        await unitNightSchema.insertMany(nightDocs, { ordered: false });
        reacquired = true;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
        // Roll back only partial nights created by this reacquire attempt if any
        await unitNightSchema.deleteMany({ booking: booking._id });
      }
    }

    if (reacquired) {
      booking.status = "confirmed";
      booking.paymentStatus = "paid";
      booking.confirmedAt = now;
      booking.expiresAt = null;
      booking.statusHistory.push({
        status: "confirmed",
        note: `Late payment verified (${payment.tranId}); nights were free and re-acquired`,
        actor: "sslcommerz",
        at: now,
      });
      await booking.save();
    } else {
      outcome = "refund_due";
      booking.paymentStatus = "refund_due";
      booking.statusHistory.push({
        status: booking.status,
        note: `Payment received (${payment.tranId}) after expiry, but nights are no longer available. Refund due.`,
        actor: "sslcommerz",
        at: now,
      });
      await booking.save();
      await bookingPaymentSchema.updateOne({ _id: payment._id }, { $set: { status: "refund_due" } });

      // Alert admin asynchronously
      if (process.env.NOTIFY_EMAIL || process.env.SMTP_USER || process.env.EMAIL_USER) {
        sendNoticeEmail({
          subject: `Refund Required: Late Payment on Expired Booking ${booking.code}`,
          title: "Refund Required for Expired Booking",
          message: `Payment ${payment.tranId} (${payment.amount} BDT) arrived after booking ${booking.code} expired and the dates were no longer available.`,
          details: {
            "Booking Code": booking.code,
            Guest: `${booking.guest.name} (${booking.guest.email})`,
            Dates: `${booking.checkIn} to ${booking.checkOut}`,
            Amount: `${payment.amount} BDT`,
            "Transaction ID": payment.tranId,
          },
        }).catch(() => {});
      }
    }
  } else if (["cancelled", "rejected"].includes(booking.status)) {
    outcome = "refund_due";
    booking.paymentStatus = "refund_due";
    booking.statusHistory.push({
      status: booking.status,
      note: `Payment received (${payment.tranId}) for ${booking.status} booking. Refund due.`,
      actor: "sslcommerz",
      at: now,
    });
    await booking.save();
    await bookingPaymentSchema.updateOne({ _id: payment._id }, { $set: { status: "refund_due" } });
  }

  await invalidateCache("admin", "units", "public");

  const updatedPayment = await bookingPaymentSchema.findById(payment._id).lean();
  if (outcome === "confirmed") {
    Promise.all([
      unitSchema.findById(booking.unit).select("unitNumber").lean(),
      categorySchema.findById(booking.category).select("name").lean(),
    ])
      .then(([unitDoc, catDoc]) =>
        sendBookingPaymentReceiptEmail({
          booking,
          unit: unitDoc,
          category: catDoc,
          payment: updatedPayment,
        }),
      )
      .catch(() => {});
  }

  return { ok: true, alreadyProcessed: false, outcome, payment: updatedPayment, booking };
};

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

  // Amount ALWAYS comes from server-side Booking.pricing.total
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
      // Keep booking in approved state so guest can retry before expiry
      if (booking.status === "approved" && booking.paymentStatus !== "paid") {
        booking.paymentStatus = "failed";
        await booking.save();
      }
    }
  }

  return res.redirect(`${clientUrl}/bookings/${encodeURIComponent(code)}?payment=failed`);
});

// GET/POST /api/v1/payments/booking/cancel
const bookingSslCancel = asyncHandler(async (req, res) => {
  const data = { ...req.query, ...req.body };
  const clientUrl = getClientBaseUrl();
  const payment = await findBookingPaymentFromData(data);
  let code = data.value_b || "";

  if (payment) {
    if (payment.status === "initiated") {
      payment.status = "cancelled";
      await payment.save();
    }
    const booking = await bookingSchema.findById(payment.booking);
    if (booking) {
      code = booking.code;
      if (booking.status === "approved" && booking.paymentStatus === "pending") {
        booking.paymentStatus = "unpaid";
        await booking.save();
      }
    }
  }

  return res.redirect(`${clientUrl}/bookings/${encodeURIComponent(code)}?payment=cancelled`);
});

// GET /api/v1/payments/booking/sandbox-checkout (strictly gated by DEMO_MODE=true & SSL_IS_LIVE!=true)
const renderBookingSandboxCheckout = asyncHandler(async (req, res) => {
  if (!isDemoModeEnabled()) {
    return res.status(403).json({
      success: false,
      message: "Demo sandbox checkout is disabled",
    });
  }

  const tranId = String(req.query.tran_id || "").trim();
  const payment = tranId
    ? await bookingPaymentSchema.findOne({ tranId }).populate({
        path: "booking",
        populate: { path: "unit", select: "unitNumber" },
      })
    : null;

  if (!payment || !payment.booking) {
    return res.status(404).json({ success: false, message: "Booking payment session not found" });
  }

  const baseUrl = process.env.BASE_URL || "/api/v1";
  const valId = `DEMO-VAL-${Date.now()}`;
  const demoSig = signDemoToken({
    tranId: payment.tranId,
    amount: payment.amount,
    valId,
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>SSLCommerz Demo Checkout — ${payment.booking.code}</title>
  <style>
    * { box-sizing: border-box; font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; }
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0B1120; color: #0F172A; padding: 20px; }
    .card { width: 100%; max-width: 440px; background: #fff; border-radius: 24px; overflow: hidden; box-shadow: 0 25px 60px rgba(0,0,0,0.45); }
    .header { background: linear-gradient(135deg, #1E3A8A, #4F46E5); color: #fff; padding: 28px 24px; text-align: center; }
    .badge { display: inline-block; background: rgba(255,255,255,0.18); font-size: 11px; font-weight: 700; padding: 4px 12px; border-radius: 99px; letter-spacing: 0.08em; text-transform: uppercase; }
    .amount { font-size: 34px; font-weight: 800; margin: 12px 0 4px; }
    .meta { font-size: 13px; opacity: 0.85; }
    .body { padding: 24px; }
    .row { display: flex; justify-content: space-between; font-size: 13px; padding: 8px 0; border-bottom: 1px solid #F1F5F9; color: #475569; }
    .row strong { color: #0F172A; }
    .btn { width: 100%; border: none; border-radius: 14px; padding: 14px; font-size: 14px; font-weight: 700; cursor: pointer; margin-top: 12px; }
    .btn-pay { background: #10B981; color: #fff; }
    .btn-fail { background: #F1F5F9; color: #E11D48; }
    .btn-cancel { background: transparent; color: #64748B; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <span class="badge">SSLCommerz Demo Sandbox</span>
      <div class="amount">৳${Number(payment.amount).toLocaleString()}</div>
      <div class="meta">Booking ${payment.booking.code} · Unit ${payment.booking.unit?.unitNumber || ""}</div>
    </div>
    <div class="body">
      <div class="row"><span>Transaction Ref</span><strong>${payment.tranId}</strong></div>
      <div class="row"><span>Amount (Locked)</span><strong>৳${Number(payment.amount).toLocaleString()} BDT</strong></div>
      <form method="POST" action="${baseUrl}/payments/booking/success">
        <input type="hidden" name="tran_id" value="${payment.tranId}" />
        <input type="hidden" name="val_id" value="${valId}" />
        <input type="hidden" name="amount" value="${payment.amount}" />
        <input type="hidden" name="currency" value="${payment.currency}" />
        <input type="hidden" name="demo_sig" value="${demoSig}" />
        <input type="hidden" name="card_type" value="bKash-SSLCommerz" />
        <button type="submit" class="btn btn-pay">✓ Confirm & Complete Booking Payment</button>
      </form>
      <form method="POST" action="${baseUrl}/payments/booking/fail">
        <input type="hidden" name="tran_id" value="${payment.tranId}" />
        <button type="submit" class="btn btn-fail">Simulate Failed Payment</button>
      </form>
      <form method="POST" action="${baseUrl}/payments/booking/cancel">
        <input type="hidden" name="tran_id" value="${payment.tranId}" />
        <button type="submit" class="btn btn-cancel">Cancel & Return</button>
      </form>
    </div>
  </div>
</body>
</html>`;

  res.setHeader("Content-Type", "text/html");
  return res.status(200).send(html);
});

module.exports = {
  initBookingSslPayment,
  bookingSslSuccess,
  bookingSslIpn,
  bookingSslFail,
  bookingSslCancel,
  renderBookingSandboxCheckout,
  processBookingPaymentSuccess,
};
