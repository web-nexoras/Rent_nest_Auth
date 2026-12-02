require("dotenv").config();

const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const { seedDemoData } = require("../helpers/units/seedService");

async function runSeed() {
  const connected = await dbConfig();
  if (!connected) {
    process.exit(1);
  }

  try {
    const result = await seedDemoData();
    console.log(
      `Demo seed complete: Property="${result.property.name}", Categories=${result.categories.length}, CreatedUnits=${result.createdCount}, UpdatedUnits=${result.updatedCount}, TotalUnits=${result.totalUnits}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  runSeed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Demo seed failed:", err);
      process.exit(1);
    });
}

module.exports = { runSeed, seedDemoData };
