const crypto = require("node:crypto");

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

const generateBookingCode = (length = 6) => {
  const bytes = crypto.randomBytes(length);
  let suffix = "";
  for (let i = 0; i < length; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return `RN-${suffix}`;
};

module.exports = { generateBookingCode };
