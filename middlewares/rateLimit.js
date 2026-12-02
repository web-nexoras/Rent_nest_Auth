const rateLimit = require("express-rate-limit");

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many attempts. Please try again in 15 minutes.",
  },
});

const publicLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => {
    const val = Number(process.env.PUBLIC_RATE_LIMIT_PER_MIN || 60);
    return Number.isFinite(val) && val > 0 ? val : 60;
  },
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many requests from this IP. Please slow down and try again in a minute.",
  },
});

module.exports = { authLimiter, publicLimiter };
