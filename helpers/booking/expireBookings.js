const bookingSchema = require("../../models/bookingSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { invalidateCache } = require("../../middlewares/redisCache");
const { ensureBookingNightsPresent } = require("./bookingUtils");
const bookingEmails = require("../email/bookingEmails");

const ORPHAN_STATUSES = new Set(["rejected", "cancelled", "expired"]);
const HEAL_THROTTLE_MS = 60 * 1000;

let lastHealAt = 0;
let inFlightHealPromise = null;

const resetSelfHealThrottle = () => {
  lastHealAt = 0;
};

/**
 * Self-heals orphan UnitNight rows of kind "booking" whose booking is
 * rejected, cancelled, expired, or missing. Never touches kind "block" rows.
 * Throttled to run at most once every 60 seconds, with single in-flight execution.
 */
const healOrphanBookingNights = async () => {
  if (inFlightHealPromise) {
    return inFlightHealPromise;
  }

  const nowMs = Date.now();
  if (nowMs - lastHealAt < HEAL_THROTTLE_MS) {
    return { healedCount: 0, throttled: true };
  }

  inFlightHealPromise = (async () => {
    try {
      const bookingNights = await unitNightSchema
        .find({ kind: "booking" })
        .select("_id booking")
        .lean();

      if (bookingNights.length === 0) {
        lastHealAt = Date.now();
        return { healedCount: 0, throttled: false };
      }

      const bookingIds = [
        ...new Set(bookingNights.filter((n) => n.booking).map((n) => String(n.booking))),
      ];

      const bookings =
        bookingIds.length > 0
          ? await bookingSchema.find({ _id: { $in: bookingIds } }).select("_id status").lean()
          : [];
      const statusById = new Map(bookings.map((b) => [String(b._id), b.status]));

      const orphanIds = [];
      for (const night of bookingNights) {
        if (!night.booking) {
          orphanIds.push(night._id);
          continue;
        }
        const bStatus = statusById.get(String(night.booking));
        if (!bStatus || ORPHAN_STATUSES.has(bStatus)) {
          orphanIds.push(night._id);
        }
      }

      let healedCount = 0;
      if (orphanIds.length > 0) {
        const res = await unitNightSchema.deleteMany({
          _id: { $in: orphanIds },
          kind: "booking",
        });
        healedCount = res.deletedCount || 0;
        if (healedCount > 0) {
          await invalidateCache("admin", "units", "public");
        }
      }

      lastHealAt = Date.now();
      return { healedCount, throttled: false };
    } finally {
      inFlightHealPromise = null;
    }
  })();

  return inFlightHealPromise;
};

/**
 * Atomically expires pending/approved bookings whose hold window (expiresAt)
 * has elapsed, frees their held UnitNight slots, and runs throttled orphan self-heal.
 */
const expireStaleBookings = async ({ now = new Date(), onExpire = null } = {}) => {
  const candidates = await bookingSchema
    .find({
      status: { $in: ["pending", "approved"] },
      expiresAt: { $ne: null, $lte: now },
    })
    .select("_id status")
    .lean();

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

  let expiredIds = [];
  if (expiredBookings.length > 0) {
    expiredIds = expiredBookings.map((b) => b._id);
    await unitNightSchema.deleteMany({ booking: { $in: expiredIds }, kind: "booking" });

    // Guard against a concurrent payment confirmation transitioning expired -> confirmed during deleteMany
    const concurrentlyConfirmed = await bookingSchema
      .find({
        _id: { $in: expiredIds },
        status: { $in: ["confirmed", "checked_in"] },
      })
      .lean();
    for (const confirmed of concurrentlyConfirmed) {
      await ensureBookingNightsPresent({ booking: confirmed });
    }

    await invalidateCache("admin", "units", "public");

    if (typeof onExpire === "function") {
      for (const booking of expiredBookings) {
        Promise.resolve(onExpire(booking)).catch((err) =>
          console.error("Booking expiry hook failed:", err.message),
        );
      }
    } else {
      for (const booking of expiredBookings) {
        bookingEmails
          .sendBookingCancelledOrExpiredEmail({ booking, kind: "expired" })
          .catch(() => {});
      }
    }
  }

  await healOrphanBookingNights();

  return {
    expiredCount: expiredBookings.length,
    expiredBookingIds: expiredIds,
  };
};

module.exports = {
  expireStaleBookings,
  healOrphanBookingNights,
  resetSelfHealThrottle,
};
