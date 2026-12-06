require("dotenv").config();

const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const unitSchema = require("../models/unitSchema");
const categorySchema = require("../models/categorySchema");

async function backfillBookingSnapshots({ apply = false } = {}) {
  const [units, categories, bookings, unitNights] = await Promise.all([
    unitSchema.find({}).select("_id unitNumber floor").lean(),
    categorySchema.find({}).select("_id name slug").lean(),
    bookingSchema.find({}).select("_id unit category unitNumber floor categoryName categorySlug").lean(),
    unitNightSchema.find({}).select("_id unit unitNumber").lean(),
  ]);

  const unitMap = new Map(units.map((u) => [String(u._id), u]));
  const catMap = new Map(categories.map((c) => [String(c._id), c]));

  const bookingOps = [];
  for (const b of bookings) {
    const u = unitMap.get(String(b.unit));
    const c = catMap.get(String(b.category));
    const patch = {};

    if (!b.unitNumber && u?.unitNumber) patch.unitNumber = u.unitNumber;
    if (!b.floor && u?.floor) patch.floor = u.floor;
    if (!b.categoryName && c?.name) patch.categoryName = c.name;
    if (!b.categorySlug && c?.slug) patch.categorySlug = String(c.slug).toLowerCase();

    if (Object.keys(patch).length > 0) {
      bookingOps.push({
        updateOne: {
          filter: { _id: b._id },
          update: { $set: patch },
        },
      });
    }
  }

  const nightOps = [];
  for (const n of unitNights) {
    const u = unitMap.get(String(n.unit));
    if (!n.unitNumber && u?.unitNumber) {
      nightOps.push({
        updateOne: {
          filter: { _id: n._id },
          update: { $set: { unitNumber: u.unitNumber } },
        },
      });
    }
  }

  let bookingsUpdated = 0;
  let unitNightsUpdated = 0;

  if (apply) {
    if (bookingOps.length > 0) {
      const res = await bookingSchema.bulkWrite(bookingOps);
      bookingsUpdated = res.modifiedCount || bookingOps.length;
    }
    if (nightOps.length > 0) {
      const res = await unitNightSchema.bulkWrite(nightOps);
      unitNightsUpdated = res.modifiedCount || nightOps.length;
    }
  }

  return {
    apply: Boolean(apply),
    bookingsExamined: bookings.length,
    bookingsNeedingUpdate: bookingOps.length,
    bookingsUpdated,
    unitNightsExamined: unitNights.length,
    unitNightsNeedingUpdate: nightOps.length,
    unitNightsUpdated,
  };
}

if (require.main === module) {
  const apply = process.argv.includes("--apply");
  (async () => {
    await dbConfig();
    const summary = await backfillBookingSnapshots({ apply });
    console.log("[backfill:snapshots]", JSON.stringify(summary));
    await mongoose.disconnect();
    process.exit(0);
  })().catch(async (err) => {
    console.error("[backfill:snapshots] failed:", err.message);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect errors
    }
    process.exit(1);
  });
}

module.exports = { backfillBookingSnapshots };
