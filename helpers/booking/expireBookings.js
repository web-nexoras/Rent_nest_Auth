const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { invalidateCache } = require("../../middlewares/redisCache");
const { sendBookingCancelledOrExpiredEmail } = require("../email/bookingEmails");

/**
 * Atomically expires pending/approved bookings whose hold window (expiresAt)
 * has elapsed and frees their held UnitNight slots.
 */
const expireStaleBookings = async ({ now = new Date(), onExpire = null } = {}) => {
  const candidates = await bookingSchema
    .find({
      status: { $in: ["pending", "approved"] },
      expiresAt: { $ne: null, $lte: now },
    })
    .select("_id status")
    .lean();

  if (candidates.length === 0) {
    return { expiredCount: 0, expiredBookingIds: [] };
  }

  const expiredBookings = [];

  for (const candidate of candidates) {
    const updated = await bookingSchema.findOneAndUpdate(
      {
        _id: candidate._id,
        status: { $in: ["pending", "approved"] },
        expiresAt: { $lte: now },
      },
      {
        $set: {
          status: "expired",
          expiredAt: now,
        },
        $push: {
          statusHistory: {
            status: "expired",
            note: "Hold expired automatically before confirmation/payment",
            actor: "system",
            at: now,
          },
        },
      },
      { returnDocument: "after" },
    );

    if (updated) {
      expiredBookings.push(updated);
    }
  }

  if (expiredBookings.length === 0) {
    return { expiredCount: 0, expiredBookingIds: [] };
  }

  const expiredIds = expiredBookings.map((b) => b._id);
  await unitNightSchema.deleteMany({ booking: { $in: expiredIds } });
  await invalidateCache("admin", "units", "public");

  if (typeof onExpire === "function") {
    for (const booking of expiredBookings) {
      Promise.resolve(onExpire(booking)).catch((err) =>
        console.error("Booking expiry hook failed:", err.message),
      );
    }
  } else {
    for (const booking of expiredBookings) {
      sendBookingCancelledOrExpiredEmail({ booking, kind: "expired" }).catch(() => {});
    }
  }

  return {
    expiredCount: expiredBookings.length,
    expiredBookingIds: expiredIds,
  };
};

module.exports = { expireStaleBookings };
