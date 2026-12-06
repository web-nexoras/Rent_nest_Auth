const propertySchema = require("../../models/propertySchema");
const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const {
  DEFAULT_PROPERTY_DATA,
  UNIT_TIERS,
  generateStandardBuildingUnits,
} = require("./unitGenerator");

async function ensureDefaultProperty() {
  return propertySchema.findOneAndUpdate(
    { slug: DEFAULT_PROPERTY_DATA.slug },
    { $setOnInsert: DEFAULT_PROPERTY_DATA },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );
}

async function ensureDefaultCategories(propertyId) {
  const categories = [];
  const categoryMap = {};

  for (const tier of UNIT_TIERS) {
    const category = await categorySchema.findOneAndUpdate(
      { slug: tier.slug },
      {
        $setOnInsert: {
          property: propertyId,
          name: tier.type,
          slug: tier.slug,
          tier: tier.tier,
          description: tier.description,
          images: [],
          amenities: tier.amenities,
          sizeSqft: tier.sizeSqft,
          bedrooms: tier.bedrooms,
          bathrooms: tier.bathrooms,
          maxGuests: tier.maxGuests,
          bedType: tier.bedType,
          nightlyRate: tier.nightlyRate,
          weeklyDiscountPercent: tier.weeklyDiscountPercent,
          fortnightDiscountPercent: tier.fortnightDiscountPercent,
          monthlyRate: tier.monthlyRate,
          minNights: tier.minNights ?? null,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
    categories.push(category);
    categoryMap[tier.slug] = category._id;
    categoryMap[tier.type] = category._id;
  }

  return { categories, categoryMap };
}

async function seedDemoData() {
  const property = await ensureDefaultProperty();
  const { categories, categoryMap } = await ensureDefaultCategories(property._id);
  const blueprint = generateStandardBuildingUnits({
    propertyId: property._id,
    categoryMap,
  });

  const existingUnits = await unitSchema.find({});
  const existingByNumber = new Map(
    existingUnits.map((unit) => [unit.unitNumber.toUpperCase(), unit]),
  );

  const toInsert = [];
  const bulkUpdates = [];

  for (const unitDoc of blueprint) {
    const existing = existingByNumber.get(unitDoc.unitNumber.toUpperCase());
    if (!existing) {
      toInsert.push(unitDoc);
      continue;
    }

    const patch = {};
    if (!existing.property) patch.property = unitDoc.property;
    if (!existing.category) patch.category = unitDoc.category;
    if (!existing.floorLevel || existing.floorLevel !== unitDoc.floorLevel) {
      patch.floorLevel = unitDoc.floorLevel;
    }
    if (!existing.view) patch.view = unitDoc.view;
    if (existing.isBookable === undefined || existing.isBookable === null) {
      patch.isBookable = true;
    }
    if (
      (existing.nightlyPremium === undefined || existing.nightlyPremium === null || existing.nightlyPremium === 0) &&
      unitDoc.nightlyPremium > 0
    ) {
      patch.nightlyPremium = unitDoc.nightlyPremium;
    }

    if (Object.keys(patch).length > 0) {
      bulkUpdates.push({
        updateOne: {
          filter: { _id: existing._id },
          update: { $set: patch },
        },
      });
    }
  }

  if (toInsert.length > 0) {
    await unitSchema.insertMany(toInsert, { ordered: false });
  }

  if (bulkUpdates.length > 0) {
    await unitSchema.bulkWrite(bulkUpdates);
  }

  const totalUnits = await unitSchema.countDocuments({});

  return {
    property,
    categories,
    createdCount: toInsert.length,
    updatedCount: bulkUpdates.length,
    totalUnits,
  };
}

module.exports = {
  ensureDefaultProperty,
  ensureDefaultCategories,
  seedDemoData,
};
