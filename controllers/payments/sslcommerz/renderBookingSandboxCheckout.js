const bookingPaymentSchema = require("../../../models/bookingPaymentSchema");
const { asyncHandler } = require("../../../middlewares/asyncHandler");
const { isDemoModeEnabled, signDemoToken } = require("../../../helpers/sslcommerz/sslCommerzService");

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

module.exports = { renderBookingSandboxCheckout };
