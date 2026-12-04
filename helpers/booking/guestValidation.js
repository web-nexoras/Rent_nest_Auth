const {
  STRICT_EMAIL_REGEX,
  BLOCKED_EMAIL_DOMAINS,
  isValidPhone,
} = require("../../helpers/auth/authUtils");

const EXTRA_DISPOSABLE_DOMAINS = new Set([
  "10minutemail.com",
  "yopmail.com",
  "guerrillamail.com",
  "trashmail.com",
  "fakeinbox.com",
  "sharklasers.com",
  "dispostable.com",
  "getnada.com",
  "temp-mail.org",
  "asdf.com",
  "none.com",
  "noemail.com",
]);

function isStrictGuestEmail(email) {
  if (typeof email !== "string") return false;
  const clean = email.trim().toLowerCase();
  if (clean.length < 6 || clean.length > 100) return false;
  if (clean.includes("..")) return false;
  if (!STRICT_EMAIL_REGEX.test(clean)) return false;

  const domain = clean.split("@")[1] || "";
  if (EXTRA_DISPOSABLE_DOMAINS.has(domain)) return false;

  // Allow @example.com inside automated integration tests, block fake domains in dev/prod
  if (process.env.NODE_ENV !== "test" && BLOCKED_EMAIL_DOMAINS.has(domain)) {
    return false;
  }

  return true;
}

function isValidGuestPhone(phone) {
  if (typeof phone !== "string") return false;
  const cleaned = phone.trim().replace(/[\s()-]/g, "");
  return isValidPhone(cleaned) || /^\+?[1-9]\d{9,14}$/.test(cleaned);
}

module.exports = {
  isStrictGuestEmail,
  isValidGuestPhone,
};
