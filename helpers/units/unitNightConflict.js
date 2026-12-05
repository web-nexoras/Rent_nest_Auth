const unitNightSchema = require("../../models/unitNightSchema");
const bookingSchema = require("../../models/bookingSchema");

// Non-live booking statuses do not block a permanent assignment.
const NON_LIVE_BOOKING_STATUSES = ["rejected", "cancelled", "expired"];

// Check whether a unit has future short-stay bookings (UnitNight records) by
// OTHER people. Returns { conflict: true, reason } when a future active booking
// by someone other than `excludeTenantId` exists, otherwise { conflict: false }.
//
// A future booking is a UnitNight whose date is today or later.
const checkFutureBookingConflict = async (unitId, excludeTenantId, excludeEmail) => {
  const today = new Date().toISOString().slice(0, 10);

  const nights = await unitNightSchema
    .find({
      unit: unitId,
      kind: "booking",
      date: { $gte: today },
    })
    .populate({
      path: "booking",
      select: "user guest.email status checkIn checkOut",
    })
    .lean();

  for (const night of nights) {
    const booking = night.booking;
    if (!booking) continue;
    if (NON_LIVE_BOOKING_STATUSES.includes(booking.status)) continue;
    if (booking.user && String(booking.user) === String(excludeTenantId)) continue;
    if (excludeEmail && String(booking.guest?.email || "").toLowerCase() === String(excludeEmail).toLowerCase()) continue;
    // Future active short-stay booking by someone else blocks permanent assignment.
    return {
      conflict: true,
      reason: `This unit has a future short-stay booking (${booking.checkIn} → ${booking.checkOut}) and cannot be permanently assigned right now.`,
    };
  }

  return { conflict: false };
};

module.exports = { checkFutureBookingConflict, NON_LIVE_BOOKING_STATUSES };
