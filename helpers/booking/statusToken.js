const crypto = require("node:crypto");

const DOMAIN_PREFIX = "booking-status:";

const getSigningSecret = () => {
  const secret = (process.env.JWT_SEC || "").trim();
  if (!secret) {
    throw new Error("JWT_SEC is not configured");
  }
  return secret;
};

const signStatusToken = (code, ttlDays = 30) => {
  const cleanCode = String(code || "").trim().toUpperCase();
  if (!cleanCode) {
    throw new Error("Booking code is required to sign status token");
  }
  const secret = getSigningSecret();
  const ttlSeconds = Number(ttlDays) * 86400;
  const expiryEpoch = Math.floor(Date.now() / 1000 + ttlSeconds);
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${DOMAIN_PREFIX}${cleanCode}:${expiryEpoch}`)
    .digest("base64url");

  return `${expiryEpoch}.${signature}`;
};

const verifyStatusToken = (code, token) => {
  if (!code || typeof code !== "string" || !token || typeof token !== "string") {
    return false;
  }
  const secret = (process.env.JWT_SEC || "").trim();
  if (!secret) {
    return false;
  }

  const parts = token.trim().split(".");
  if (parts.length !== 2) {
    return false;
  }

  const [expiryStr, sig] = parts;
  if (!/^\d+$/.test(expiryStr) || !sig) {
    return false;
  }

  const expiryEpoch = Number(expiryStr);
  if (!Number.isFinite(expiryEpoch) || expiryEpoch <= Math.floor(Date.now() / 1000)) {
    return false;
  }

  const cleanCode = code.trim().toUpperCase();
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${DOMAIN_PREFIX}${cleanCode}:${expiryStr}`)
    .digest("base64url");

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (sigBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(sigBuf, expectedBuf);
};

module.exports = {
  signStatusToken,
  verifyStatusToken,
};
