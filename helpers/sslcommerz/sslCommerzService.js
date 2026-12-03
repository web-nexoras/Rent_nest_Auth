const crypto = require("node:crypto");

// SSLCommerz gateway session and strict server-side payment validation helper
const isLiveSsl = () => String(process.env.SSL_IS_LIVE).toLowerCase() === "true";

const isDemoModeEnabled = () =>
  !isLiveSsl() && String(process.env.DEMO_MODE).toLowerCase() === "true";

const getSslBaseUrl = () =>
  isLiveSsl() ? "https://securepay.sslcommerz.com" : "https://sandbox.sslcommerz.com";

const getStoreCredentials = () => {
  const store_id = (process.env.SSL_STORE_ID || "").trim();
  const store_passwd = (process.env.SSL_STORE_PASSWORD || "").trim();
  if (!store_id || !store_passwd) {
    throw new Error(
      "SSLCommerz credentials (SSL_STORE_ID and SSL_STORE_PASSWORD) are not configured",
    );
  }
  return { store_id, store_passwd };
};

const getDemoSecret = () => {
  const secret = (process.env.JWT_SEC || "").trim();
  if (!secret) {
    throw new Error("JWT_SEC is not configured");
  }
  return secret;
};

const getServerOrigin = (req) => {
  const configured = (process.env.PUBLIC_API_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const port = process.env.PORT || 5000;
  return `${req.protocol}://${req.get("host") || `localhost:${port}`}`;
};

const signDemoToken = ({ tranId, amount, valId }) =>
  crypto
    .createHmac("sha256", getDemoSecret())
    .update(`${tranId}:${Number(amount)}:${valId}`)
    .digest("hex");

const verifyDemoToken = ({ tranId, amount, valId, sig }) => {
  if (!sig || !tranId || !valId) return false;
  const expected = signDemoToken({ tranId, amount, valId });
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

const initSslSession = async (payload) => {
  const baseUrl = getSslBaseUrl();
  const { store_id, store_passwd } = getStoreCredentials();

  const params = new URLSearchParams({
    store_id,
    store_passwd,
    ...Object.fromEntries(
      Object.entries(payload).map(([k, v]) => [k, v == null ? "" : String(v)]),
    ),
  });

  const response = await fetch(`${baseUrl}/gwprocess/v4/api.php`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
    signal: AbortSignal.timeout(8000),
  });

  return response.json();
};

const validateSslPayment = async (valId) => {
  if (!valId) return null;
  const baseUrl = getSslBaseUrl();
  const { store_id, store_passwd } = getStoreCredentials();

  const query = new URLSearchParams({
    val_id: String(valId),
    store_id,
    store_passwd,
    format: "json",
  });

  try {
    const response = await fetch(
      `${baseUrl}/validator/api/validationserverAPI.php?${query.toString()}`,
      { signal: AbortSignal.timeout(8000) },
    );
    return await response.json();
  } catch (error) {
    console.error("SSLCommerz validation error:", error.message);
    return null;
  }
};

/**
 * Strictly validates an SSLCommerz callback or IPN payload.
 * Never confirms without val_id, valid gateway status, matching tran_id,
 * matching amount, and matching currency.
 */
const verifySslGatewayPayload = async ({
  data = {},
  expectedTranId,
  expectedAmount,
  expectedCurrency = "BDT",
}) => {
  const valId = data.val_id ? String(data.val_id).trim() : "";
  if (!valId) {
    return { ok: false, reason: "Missing val_id in payment callback" };
  }

  // Local signed demo sandbox verification when DEMO_MODE=true and SSL_IS_LIVE!=true
  if (
    isDemoModeEnabled() &&
    valId.startsWith("DEMO-VAL-") &&
    data.demo_sig &&
    verifyDemoToken({
      tranId: data.tran_id || expectedTranId,
      amount: data.amount ?? data.store_amount ?? expectedAmount,
      valId,
      sig: data.demo_sig,
    })
  ) {
    const callbackTranId = String(data.tran_id || "").trim();
    const callbackAmount = Number(data.amount ?? data.store_amount);
    const callbackCurrency = String(data.currency || "BDT").trim().toUpperCase();

    if (callbackTranId !== expectedTranId) {
      return { ok: false, reason: "Transaction ID mismatch" };
    }
    if (!Number.isFinite(callbackAmount) || Math.abs(callbackAmount - Number(expectedAmount)) > 0.01) {
      return { ok: false, reason: "Payment amount mismatch" };
    }
    if (callbackCurrency !== expectedCurrency.toUpperCase()) {
      return { ok: false, reason: "Payment currency mismatch" };
    }

    return {
      ok: true,
      validation: {
        status: "VALID",
        val_id: valId,
        tran_id: callbackTranId,
        amount: callbackAmount,
        currency: callbackCurrency,
        bank_tran_id: data.bank_tran_id || `DEMO-BANK-${Date.now()}`,
        card_type: data.card_type || "SSLCommerz-Demo",
        card_issuer: data.card_issuer || "SSLCommerz Sandbox",
        store_amount: callbackAmount,
      },
    };
  }

  const validation = await validateSslPayment(valId);
  if (!validation) {
    return { ok: false, reason: "SSLCommerz validation API unreachable or returned empty response" };
  }

  const gatewayStatus = String(validation.status || "").trim().toUpperCase();
  if (!["VALID", "VALIDATED"].includes(gatewayStatus)) {
    return { ok: false, reason: `Invalid payment status from gateway: ${validation.status || "unknown"}` };
  }

  const gatewayTranId = String(validation.tran_id || "").trim();
  if (gatewayTranId !== expectedTranId) {
    return { ok: false, reason: `Transaction ID mismatch (expected ${expectedTranId}, got ${gatewayTranId})` };
  }

  const paidAmount = Number(validation.amount ?? validation.currency_amount);
  if (!Number.isFinite(paidAmount) || Math.abs(paidAmount - Number(expectedAmount)) > 0.01) {
    return { ok: false, reason: `Amount mismatch (expected ${expectedAmount}, got ${paidAmount})` };
  }

  const gatewayCurrency = String(
    validation.currency || validation.currency_type || "BDT",
  )
    .trim()
    .toUpperCase();
  if (gatewayCurrency !== expectedCurrency.toUpperCase()) {
    return { ok: false, reason: `Currency mismatch (expected ${expectedCurrency}, got ${gatewayCurrency})` };
  }

  return { ok: true, validation };
};

module.exports = {
  isLiveSsl,
  isDemoModeEnabled,
  getSslBaseUrl,
  getStoreCredentials,
  getServerOrigin,
  signDemoToken,
  verifyDemoToken,
  initSslSession,
  validateSslPayment,
  verifySslGatewayPayload,
};
