const rateLimit = require("express-rate-limit");

const parsePositiveLimit = (envVar, fallback) => {
  const val = Number(process.env[envVar] || fallback);
  return Number.isFinite(val) && val > 0 ? val : fallback;
};

const createEnvLimiter = ({ windowMs, envVar, defaultLimit, message }) =>
  rateLimit({
    windowMs,
    limit: () => parsePositiveLimit(envVar, defaultLimit),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message,
    },
  });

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

const publicLimiter = createEnvLimiter({
  windowMs: 60 * 1000,
  envVar: "PUBLIC_RATE_LIMIT_PER_MIN",
  defaultLimit: 60,
  message: "Too many requests from this IP. Please slow down and try again in a minute.",
});

const bookingCreateLimiter = createEnvLimiter({
  windowMs: 60 * 60 * 1000,
  envVar: "BOOKING_CREATE_LIMIT_PER_HOUR",
  defaultLimit: 5,
  message: "Too many booking requests from this IP. Please try again in an hour.",
});

const contactLimiter = createEnvLimiter({
  windowMs: 60 * 60 * 1000,
  envVar: "CONTACT_LIMIT_PER_HOUR",
  defaultLimit: 5,
  message: "Too many contact submissions from this IP. Please try again in an hour.",
});

const guestLookupLimiter = createEnvLimiter({
  windowMs: 15 * 60 * 1000,
  envVar: "GUEST_LOOKUP_LIMIT_PER_15MIN",
  defaultLimit: 10,
  message: "Too many booking lookup or action requests. Please try again in 15 minutes.",
});

module.exports = {
  authLimiter,
  publicLimiter,
  bookingCreateLimiter,
  contactLimiter,
  guestLookupLimiter,
};
