require("dotenv").config();

const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const categorySchema = require("../models/categorySchema");
const { getOrInitProperty } = require("../helpers/property/propertyService");
const { checkPricingMonotonic, deriveSafeMonthlyRate } = require("../helpers/booking/pricing");

async function fixCategoryPricing({ apply = false } = {}) {
  const property = await getOrInitProperty();
  const categories = await categorySchema.find({}).lean();

  const changes = [];
  let updatedCount = 0;

  for (const cat of categories) {
    const check = checkPricingMonotonic(cat, property);
    if (check.ok) continue;

    const newMonthlyRate = deriveSafeMonthlyRate(cat, property);
    changes.push({
      categoryId: String(cat._id),
      slug: cat.slug,
      name: cat.name,
      oldMonthlyRate: cat.monthlyRate,
      newMonthlyRate,
      reason: check.message,
    });

    if (apply) {
      await categorySchema.updateOne(
        { _id: cat._id },
        { $set: { monthlyRate: newMonthlyRate } },
      );
      updatedCount += 1;
    }
  }

  return {
    apply: Boolean(apply),
    examinedCount: categories.length,
    failingCount: changes.length,
    updatedCount,
    changes,
  };
}

if (require.main === module) {
  const apply = process.argv.includes("--apply");
  (async () => {
    await dbConfig();
    const summary = await fixCategoryPricing({ apply });
    console.log("[fixCategoryPricing]", JSON.stringify(summary, null, 2));
    await mongoose.disconnect();
    process.exit(0);
  })().catch(async (err) => {
    console.error("[fixCategoryPricing] failed:", err.message);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect errors
    }
    process.exit(1);
  });
}

module.exports = { fixCategoryPricing };
