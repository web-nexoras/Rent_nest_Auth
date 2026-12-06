require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const propertySchema = require("../models/propertySchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");
const bookingSchema = require("../models/bookingSchema");
const { parseNumber } = require("../helpers/numbers");
const { toSlug, parseStringArray } = require("../helpers/categories/categoryUtils");
const { assertPricingMonotonic } = require("../helpers/booking/pricing");
const { invalidatePropertyCache } = require("../helpers/property/propertyService");

function validationError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function validateAndNormalizeSetup(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw validationError("Setup JSON root must be an object");
  }

  const rawProp = raw.property;
  if (!rawProp || typeof rawProp !== "object" || Array.isArray(rawProp)) {
    throw validationError("Setup JSON must contain a 'property' object");
  }

  const propName = typeof rawProp.name === "string" ? rawProp.name.trim() : "";
  const propSlug = toSlug(rawProp.slug || propName);
  if (!propName) throw validationError("property.name is required and cannot be empty");
  if (!propSlug) throw validationError("property.slug is required");

  if (rawProp.approvalMode !== undefined && !["manual", "instant"].includes(rawProp.approvalMode)) {
    throw validationError("property.approvalMode must be 'manual' or 'instant'");
  }

  const propertyConfig = {
    name: propName,
    slug: propSlug,
    currency: String(rawProp.currency || "BDT").trim().toUpperCase(),
    timezone: String(rawProp.timezone || "Asia/Dhaka").trim(),
    checkInTime: String(rawProp.checkInTime || "14:00").trim(),
    checkOutTime: String(rawProp.checkOutTime || "11:00").trim(),
    approvalMode: rawProp.approvalMode || "manual",
    cancellationPolicy:
      typeof rawProp.cancellationPolicy === "string" ? rawProp.cancellationPolicy.trim() : "",
  };

  const propNumericSpecs = [
    ["taxPercent", rawProp.taxPercent ?? 0, { min: 0, max: 100 }],
    ["serviceChargePercent", rawProp.serviceChargePercent ?? 0, { min: 0, max: 100 }],
    ["cleaningFee", rawProp.cleaningFee ?? 0, { min: 0 }],
    ["pendingHoldHours", rawProp.pendingHoldHours ?? 24, { min: 1, integer: true }],
    ["approvedHoldHours", rawProp.approvedHoldHours ?? 12, { min: 1, integer: true }],
    ["paymentHoldMinutes", rawProp.paymentHoldMinutes ?? 30, { min: 5, max: 1440, integer: true }],
    ["minNights", rawProp.minNights ?? 1, { min: 1, integer: true }],
    ["maxNights", rawProp.maxNights ?? 90, { min: 1, integer: true }],
    ["weeklyThresholdNights", rawProp.weeklyThresholdNights ?? 7, { min: 2, integer: true }],
    ["fortnightThresholdNights", rawProp.fortnightThresholdNights ?? 15, { min: 3, integer: true }],
    ["monthlyThresholdNights", rawProp.monthlyThresholdNights ?? 30, { min: 7, integer: true }],
  ];

  for (const [field, val, opts] of propNumericSpecs) {
    const parsed = parseNumber(val, `property.${field}`, opts);
    if (parsed.error) throw validationError(parsed.error);
    propertyConfig[field] = parsed.value;
  }

  if (propertyConfig.minNights > propertyConfig.maxNights) {
    throw validationError("property.minNights cannot exceed property.maxNights");
  }
  if (
    !(
      propertyConfig.weeklyThresholdNights < propertyConfig.fortnightThresholdNights &&
      propertyConfig.fortnightThresholdNights < propertyConfig.monthlyThresholdNights
    )
  ) {
    throw validationError(
      "property thresholds must satisfy weeklyThresholdNights < fortnightThresholdNights < monthlyThresholdNights",
    );
  }

  const rawModules = rawProp.modules || {};
  if (typeof rawModules !== "object" || Array.isArray(rawModules)) {
    throw validationError("property.modules must be an object");
  }
  if (rawModules.longTermRental !== undefined && typeof rawModules.longTermRental !== "boolean") {
    throw validationError("property.modules.longTermRental must be a boolean");
  }
  propertyConfig.modules = {
    longTermRental: rawModules.longTermRental !== false,
  };

  const rawPayments = rawProp.payments || {};
  if (typeof rawPayments !== "object" || Array.isArray(rawPayments)) {
    throw validationError("property.payments must be an object");
  }
  if (rawPayments.onlineEnabled !== undefined && typeof rawPayments.onlineEnabled !== "boolean") {
    throw validationError("property.payments.onlineEnabled must be a boolean");
  }
  propertyConfig.payments = {
    onlineEnabled: Boolean(rawPayments.onlineEnabled),
    offlineInstructions:
      typeof rawPayments.offlineInstructions === "string"
        ? rawPayments.offlineInstructions.trim()
        : "",
  };

  const rawContact = rawProp.contact || {};
  propertyConfig.contact = {
    email: typeof rawContact.email === "string" ? rawContact.email.trim() : "",
    phone: typeof rawContact.phone === "string" ? rawContact.phone.trim() : "",
    whatsapp: typeof rawContact.whatsapp === "string" ? rawContact.whatsapp.trim() : "",
    address: typeof rawContact.address === "string" ? rawContact.address.trim() : "",
    city: typeof rawContact.city === "string" ? rawContact.city.trim() : "",
    country: typeof rawContact.country === "string" ? rawContact.country.trim() : "",
  };

  if (!Array.isArray(raw.categories)) {
    throw validationError("Setup JSON must contain a 'categories' array");
  }
  if (!Array.isArray(raw.units)) {
    throw validationError("Setup JSON must contain a 'units' array");
  }

  const seenCategorySlugs = new Set();
  const categories = raw.categories.map((rawCat, idx) => {
    if (!rawCat || typeof rawCat !== "object") {
      throw validationError(`categories[${idx}] must be an object`);
    }
    const name = typeof rawCat.name === "string" ? rawCat.name.trim() : "";
    const slug = toSlug(rawCat.slug || name);
    if (!name) throw validationError(`categories[${idx}].name is required`);
    if (!slug) throw validationError(`categories[${idx}].slug is required`);
    if (seenCategorySlugs.has(slug)) {
      throw validationError(`Duplicate category slug in setup file: ${slug}`);
    }
    seenCategorySlugs.add(slug);

    if (!["economy", "comfort", "luxury"].includes(rawCat.tier)) {
      throw validationError(`categories[${idx}].tier must be economy, comfort, or luxury`);
    }

    const numSpecs = [
      ["sizeSqft", rawCat.sizeSqft, { required: true, min: 0 }],
      ["bedrooms", rawCat.bedrooms, { required: true, min: 0, integer: true }],
      ["bathrooms", rawCat.bathrooms ?? 1, { min: 1, integer: true }],
      ["maxGuests", rawCat.maxGuests, { required: true, min: 1, integer: true }],
      ["nightlyRate", rawCat.nightlyRate, { required: true, min: 0 }],
      ["weeklyDiscountPercent", rawCat.weeklyDiscountPercent ?? 0, { min: 0, max: 100 }],
      ["fortnightDiscountPercent", rawCat.fortnightDiscountPercent ?? 0, { min: 0, max: 90 }],
      ["monthlyRate", rawCat.monthlyRate, { required: true, min: 0 }],
    ];

    const parsedNums = {};
    for (const [k, v, opts] of numSpecs) {
      const res = parseNumber(v, `categories[${idx}].${k}`, opts);
      if (res.error) throw validationError(res.error);
      parsedNums[k] = res.value;
    }

    let minNights = null;
    if (rawCat.minNights !== undefined && rawCat.minNights !== null && rawCat.minNights !== "") {
      const resMin = parseNumber(rawCat.minNights, `categories[${idx}].minNights`, {
        min: 1,
        integer: true,
      });
      if (resMin.error) throw validationError(resMin.error);
      minNights = resMin.value;
    }

    const normalized = {
      name,
      slug,
      tier: rawCat.tier,
      description: typeof rawCat.description === "string" ? rawCat.description.trim() : "",
      images: parseStringArray(rawCat.images) || [],
      amenities: parseStringArray(rawCat.amenities) || [],
      sizeSqft: parsedNums.sizeSqft,
      bedrooms: parsedNums.bedrooms,
      bathrooms: parsedNums.bathrooms,
      maxGuests: parsedNums.maxGuests,
      bedType: typeof rawCat.bedType === "string" ? rawCat.bedType.trim() : "",
      nightlyRate: parsedNums.nightlyRate,
      weeklyDiscountPercent: parsedNums.weeklyDiscountPercent,
      fortnightDiscountPercent: parsedNums.fortnightDiscountPercent,
      monthlyRate: parsedNums.monthlyRate,
      minNights,
      isActive: rawCat.isActive !== undefined ? Boolean(rawCat.isActive) : true,
    };

    assertPricingMonotonic(normalized, propertyConfig);
    return normalized;
  });

  const seenUnitNumbers = new Set();
  const units = raw.units.map((rawUnit, idx) => {
    if (!rawUnit || typeof rawUnit !== "object") {
      throw validationError(`units[${idx}] must be an object`);
    }
    const unitNumber = typeof rawUnit.unitNumber === "string" ? rawUnit.unitNumber.trim() : "";
    if (!unitNumber) throw validationError(`units[${idx}].unitNumber is required`);
    const unitKey = unitNumber.toUpperCase();
    if (seenUnitNumbers.has(unitKey)) {
      throw validationError(`Duplicate unitNumber in setup file: ${unitNumber}`);
    }
    seenUnitNumbers.add(unitKey);

    const catSlug = toSlug(rawUnit.categorySlug || rawUnit.category || "");
    if (!catSlug) throw validationError(`units[${idx}].category slug is required`);

    const floorLevelRes = parseNumber(rawUnit.floorLevel ?? 1, `units[${idx}].floorLevel`, {
      min: 1,
      integer: true,
    });
    if (floorLevelRes.error) throw validationError(floorLevelRes.error);

    const premiumRes = parseNumber(rawUnit.nightlyPremium ?? 0, `units[${idx}].nightlyPremium`, {
      min: 0,
    });
    if (premiumRes.error) throw validationError(premiumRes.error);

    const rentRes = parseNumber(rawUnit.rentAmount ?? 0, `units[${idx}].rentAmount`, {
      required: true,
      min: 0,
    });
    if (rentRes.error) throw validationError(rentRes.error);

    const dueDayRes = parseNumber(rawUnit.rentDueDay ?? 5, `units[${idx}].rentDueDay`, {
      min: 1,
      max: 31,
      integer: true,
    });
    if (dueDayRes.error) throw validationError(dueDayRes.error);

    const sizeRes =
      rawUnit.sizeSqft !== undefined
        ? parseNumber(rawUnit.sizeSqft, `units[${idx}].sizeSqft`, { min: 0 })
        : null;
    if (sizeRes?.error) throw validationError(sizeRes.error);

    const bedroomsRes =
      rawUnit.bedrooms !== undefined
        ? parseNumber(rawUnit.bedrooms, `units[${idx}].bedrooms`, { min: 0, integer: true })
        : null;
    if (bedroomsRes?.error) throw validationError(bedroomsRes.error);

    return {
      unitNumber,
      floor: typeof rawUnit.floor === "string" ? rawUnit.floor.trim() : "",
      floorLevel: floorLevelRes.value,
      categorySlug: catSlug,
      view: typeof rawUnit.view === "string" ? rawUnit.view.trim() : "",
      nightlyPremium: premiumRes.value,
      rentAmount: rentRes.value,
      rentDueDay: dueDayRes.value,
      sizeSqft: sizeRes ? sizeRes.value : undefined,
      bedrooms: bedroomsRes ? bedroomsRes.value : undefined,
      isBookable: rawUnit.isBookable !== undefined ? Boolean(rawUnit.isBookable) : true,
      description: typeof rawUnit.description === "string" ? rawUnit.description.trim() : "",
    };
  });

  return { propertyConfig, categories, units, seenCategorySlugs };
}

async function setupProperty({ filePath, apply = false, force = false } = {}) {
  if (!filePath || typeof filePath !== "string") {
    throw validationError("Path to setup JSON file is required");
  }
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw validationError(`Setup JSON file not found: ${absPath}`);
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(absPath, "utf8"));
  } catch (err) {
    throw validationError(`Invalid JSON in setup file: ${err.message}`);
  }

  const { propertyConfig, categories, units, seenCategorySlugs } = validateAndNormalizeSetup(raw);

  // Verify every unit categorySlug exists either in setup categories or already in DB
  const existingDbCats = await categorySchema.find({}).lean();
  const dbCatBySlug = new Map(existingDbCats.map((c) => [c.slug, c]));
  for (const unit of units) {
    if (!seenCategorySlugs.has(unit.categorySlug) && !dbCatBySlug.has(unit.categorySlug)) {
      throw validationError(
        `Unit ${unit.unitNumber} references unknown category slug '${unit.categorySlug}'`,
      );
    }
  }

  const existingProperty =
    (await propertySchema.findOne({ slug: propertyConfig.slug })) ||
    (await propertySchema.findOne({}).sort({ createdAt: 1 }));

  let propertyDoc = existingProperty;
  const propertyAction = existingProperty ? "update" : "create";

  if (apply) {
    if (existingProperty) {
      Object.assign(existingProperty, propertyConfig);
      await existingProperty.save();
      propertyDoc = existingProperty;
    } else {
      propertyDoc = await propertySchema.create(propertyConfig);
    }
  }

  const propertyId = propertyDoc?._id || new mongoose.Types.ObjectId();

  let categoriesCreated = 0;
  let categoriesUpdated = 0;
  const categoryMap = new Map(existingDbCats.map((c) => [c.slug, c]));

  for (const cat of categories) {
    const existing = dbCatBySlug.get(cat.slug);
    if (existing) {
      categoriesUpdated += 1;
      if (apply) {
        await categorySchema.updateOne(
          { _id: existing._id },
          { $set: { ...cat, property: propertyId } },
        );
        const reloaded = await categorySchema.findById(existing._id).lean();
        categoryMap.set(cat.slug, reloaded);
      }
    } else {
      categoriesCreated += 1;
      if (apply) {
        const created = await categorySchema.create({ ...cat, property: propertyId });
        categoryMap.set(cat.slug, created);
      }
    }
  }

  const existingUnits = await unitSchema.find({}).lean();
  const existingUnitByNumber = new Map(
    existingUnits.map((u) => [String(u.unitNumber).trim().toUpperCase(), u]),
  );

  let unitsCreated = 0;
  let unitsUpdated = 0;
  const skippedProtected = [];

  for (const unitInput of units) {
    const existing = existingUnitByNumber.get(unitInput.unitNumber.toUpperCase());
    const catDoc = categoryMap.get(unitInput.categorySlug) || null;
    const catId = catDoc?._id || null;

    const unitFields = {
      unitNumber: unitInput.unitNumber,
      property: propertyId,
      category: catId,
      floor: unitInput.floor,
      floorLevel: unitInput.floorLevel,
      view: unitInput.view,
      nightlyPremium: unitInput.nightlyPremium,
      rentAmount: unitInput.rentAmount,
      rentDueDay: unitInput.rentDueDay,
      sizeSqft: unitInput.sizeSqft ?? catDoc?.sizeSqft,
      bedrooms: unitInput.bedrooms ?? catDoc?.bedrooms,
      isBookable: unitInput.isBookable,
      description: unitInput.description,
    };

    if (!existing) {
      unitsCreated += 1;
      if (apply) {
        await unitSchema.create({ ...unitFields, status: "vacant" });
      }
      continue;
    }

    const hasBooking = await bookingSchema.exists({ unit: existing._id });
    const isProtected = Boolean(existing.assignedTenant) || Boolean(hasBooking);

    if (isProtected && !force) {
      skippedProtected.push({
        unitNumber: existing.unitNumber,
        reason: existing.assignedTenant ? "assignedTenant" : "hasBooking",
      });
      continue;
    }

    unitsUpdated += 1;
    if (apply) {
      await unitSchema.updateOne({ _id: existing._id }, { $set: unitFields });
    }
  }

  if (apply) {
    invalidatePropertyCache();
  }

  return {
    apply: Boolean(apply),
    force: Boolean(force),
    filePath: absPath,
    property: {
      slug: propertyConfig.slug,
      name: propertyConfig.name,
      action: propertyAction,
    },
    categories: {
      total: categories.length,
      created: categoriesCreated,
      updated: categoriesUpdated,
    },
    units: {
      total: units.length,
      created: unitsCreated,
      updated: unitsUpdated,
      skippedProtected,
    },
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const force = args.includes("--force");
  const filePath = args.find((a) => !a.startsWith("--"));

  (async () => {
    const connected = await dbConfig();
    if (!connected) {
      throw new Error("Could not connect to database");
    }
    const summary = await setupProperty({ filePath, apply, force });
    console.log("[setup:property]", JSON.stringify(summary, null, 2));
    await mongoose.disconnect();
    process.exit(0);
  })().catch(async (err) => {
    console.error("[setup:property] failed:", err.message);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect failure
    }
    process.exit(1);
  });
}

module.exports = { setupProperty, validateAndNormalizeSetup };
