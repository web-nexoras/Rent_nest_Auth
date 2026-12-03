require("dotenv").config();

const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const contactMessageSchema = require("../models/contactMessageSchema");
const unitSchema = require("../models/unitSchema");
const { seedDemoData } = require("../helpers/units/seedService");
const { resetSelfHealThrottle } = require("../helpers/booking/expireBookings");
const { invalidateCache } = require("../middlewares/redisCache");

async function resetDemoData() {
  resetSelfHealThrottle();
  await Promise.all([
    unitNightSchema.deleteMany({}),
    bookingPaymentSchema.deleteMany({}),
    bookingSchema.deleteMany({}),
    contactMessageSchema.deleteMany({}),
  ]);

  // Ensure all 48 demo units are bookable unless occupied by a long-term tenant
  await unitSchema.updateMany(
    { assignedTenant: null },
    { $set: { isBookable: true } },
  );

  const seeded = await seedDemoData();
  await invalidateCache("*");
  return seeded;
}

async function run() {
  const connected = await dbConfig();
  if (!connected) {
    console.error("Cannot reset demo data without a database connection.");
    process.exit(1);
  }

  try {
    const result = await resetDemoData();
    console.log(
      `Demo reset complete: Property="${result.property.name}", Categories=${result.categories.length}, TotalUnits=${result.totalUnits}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Demo reset failed:", err);
      process.exit(1);
    });
}

module.exports = { resetDemoData, run };
