require("dotenv").config();
const mongoose = require("mongoose");
const {
  aggregateGuestsFromBookings,
  anonymizeGuestByKey,
} = require("../helpers/guests/guestService");
const { addDays, getTodayInTimezone } = require("../helpers/booking/dates");

async function anonymizeOldGuests({
  olderThanYears = 2,
  apply = false,
  now = new Date(),
  actorEmail = "retention-script",
} = {}) {
  const years = Number(olderThanYears);
  if (!Number.isFinite(years) || years <= 0) {
    throw new Error("--older-than-years must be a positive number");
  }

  const cutoffDate = new Date(now.getTime());
  cutoffDate.setUTCFullYear(cutoffDate.getUTCFullYear() - Math.floor(years));
  const fractionalDays = Math.round((years - Math.floor(years)) * 365);
  if (fractionalDays > 0) {
    cutoffDate.setUTCDate(cutoffDate.getUTCDate() - fractionalDays);
  }
  const cutoffStr = addDays(
    getTodayInTimezone("Asia/Dhaka", now),
    -Math.round(years * 365),
  );

  const guests = await aggregateGuestsFromBookings();
  const candidates = guests.filter((g) => {
    if (g.activeCount > 0) return false;
    const latestBookingDate = (g.bookings || [])
      .map((b) => b.checkOut || b.checkIn || "")
      .sort()
      .pop();
    const isOldByStay = latestBookingDate ? latestBookingDate <= cutoffStr : true;
    const isOldByActivity = new Date(g.latestActivityAt || 0) <= cutoffDate;
    return isOldByStay && isOldByActivity;
  });

  const results = [];
  for (const guest of candidates) {
    const res = await anonymizeGuestByKey({
      key: guest.key,
      actorEmail,
      dryRun: !apply,
    });
    results.push(res);
  }

  return {
    dryRun: !apply,
    olderThanYears: years,
    cutoffStr,
    candidateCount: candidates.length,
    anonymizedGuests: results.length,
    results,
  };
}

function parseCliArgs(argv) {
  let apply = false;
  let olderThanYears = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
    } else if (arg.startsWith("--older-than-years=")) {
      olderThanYears = Number(arg.split("=")[1]);
    } else if (arg === "--older-than-years" && argv[i + 1]) {
      olderThanYears = Number(argv[i + 1]);
      i += 1;
    }
  }

  return { apply, olderThanYears };
}

if (require.main === module) {
  (async () => {
    const { apply, olderThanYears } = parseCliArgs(process.argv.slice(2));
    if (!olderThanYears || !Number.isFinite(olderThanYears) || olderThanYears <= 0) {
      console.error("Usage: node scripts/anonymizeOldGuests.js --older-than-years N [--apply]");
      process.exit(1);
    }

    const uri = process.env.DB_URL || process.env.MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
      console.error("DB_URL / MONGO_URL / MONGODB_URI is not configured");
      process.exit(1);
    }

    await mongoose.connect(uri);
    try {
      const summary = await anonymizeOldGuests({ olderThanYears, apply });
      console.log(JSON.stringify(summary, null, 2));
    } finally {
      await mongoose.disconnect();
    }
  })().catch((err) => {
    console.error("anonymizeOldGuests error:", err.message);
    process.exit(1);
  });
}

module.exports = { anonymizeOldGuests };
