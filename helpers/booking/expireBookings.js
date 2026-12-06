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
        .select("_id booking extensionId")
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
          ? await bookingSchema.find({ _id: { $in: bookingIds } }).select("_id status extensions").lean()
          : [];
      const bookingById = new Map(bookings.map((b) => [String(b._id), b]));

      const orphanIds = [];
      for (const night of bookingNights) {
        if (!night.booking) {
          orphanIds.push(night._id);
          continue;
        }
        const bDoc = bookingById.get(String(night.booking));
        if (!bDoc || ORPHAN_STATUSES.has(bDoc.status)) {
          orphanIds.push(night._id);
          continue;
        }
        if (night.extensionId && Array.isArray(bDoc.extensions)) {
          const ext = bDoc.extensions.find((e) => String(e._id) === String(night.extensionId));
          if (ext && (ext.status === "expired" || ext.status === "cancelled")) {
            orphanIds.push(night._id);
          }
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

  // Also expire pending stay extensions whose hold elapsed (releasing ONLY their extensionId nights)
  const extCandidates = await bookingSchema
    .find({
      extensions: {
        $elemMatch: {
          status: "pending_payment",
          expiresAt: { $ne: null, $lte: now },
        },
      },
    })
    .select("_id status extensions")
    .lean();

  let expiredExtensionsCount = 0;
  for (const bDoc of extCandidates) {
    const dueExts = (bDoc.extensions || []).filter(
      (ext) => ext.status === "pending_payment" && ext.expiresAt && new Date(ext.expiresAt) <= now,
    );
    for (const ext of dueExts) {
      const updated = await bookingSchema.findOneAndUpdate(
        {
          _id: bDoc._id,
          extensions: {
            $elemMatch: {
              _id: ext._id,
              status: "pending_payment",
              expiresAt: { $lte: now },
            },
          },
        },
        {
          $set: {
            "extensions.$.status": "expired",
            "extensions.$.expiredAt": now,
          },
          $push: {
            statusHistory: {
              status: bDoc.status,
              note: `Stay extension hold expired (${ext.fromDate} -> ${ext.toDate}); extension nights released`,
              actor: "system",
              at: now,
            },
          },
        },
        { returnDocument: "after" },
      );

      if (updated) {
        expiredExtensionsCount += 1;
        await unitNightSchema.deleteMany({
          booking: bDoc._id,
          extensionId: ext._id,
          kind: "booking",
        });
      }
    }
  }

  if (expiredExtensionsCount > 0) {
    await invalidateCache("admin", "units", "public");
  }

  await healOrphanBookingNights();

  return {
    expiredCount: expiredBookings.length,
    expiredBookingIds: expiredIds,
    expiredExtensionsCount,
  };
};

module.exports = {
  expireStaleBookings,
  healOrphanBookingNights,
  resetSelfHealThrottle,
};
