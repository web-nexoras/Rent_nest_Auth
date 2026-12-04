const bookingSchema = require("../../models/bookingSchema");

// Non-live booking statuses are never a valid "selected unit" to surface to admins.
const NON_LIVE_BOOKING_STATUSES = ["rejected", "cancelled", "expired"];

// Return a user's latest live booking (short-stay or monthly) with the unit
// populated (including assignedTenant so admins can see if it is already taken).
// Returns null when the user has no live booking.
const getRequestedUnit = async (userId, email) => {
  const booking = await bookingSchema
    .findOne({
      $or: [{ user: userId }, { "guest.email": String(email || "").toLowerCase() }],
      status: { $nin: NON_LIVE_BOOKING_STATUSES },
    })
    .populate("unit", "unitNumber floor rentAmount sizeSqft bedrooms status assignedTenant assignedMonth")
    .populate("category", "name slug")
    .select("code user guest.email unit category checkIn checkOut nights status paymentStatus pricing.total createdAt")
    .sort({ createdAt: -1 })
    .lean();

  return booking || null;
};

module.exports = { getRequestedUnit, NON_LIVE_BOOKING_STATUSES };
