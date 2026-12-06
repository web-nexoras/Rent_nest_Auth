require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");
const bookingSchema = require("../models/bookingSchema");
const authSchema = require("../models/authSchema");
const categorySchema = require("../models/categorySchema");
const unitSchema = require("../models/unitSchema");

const TEST_EMAIL_REGEX = /(@example\.(com|org|net)|\.test|\.demo|@rentnest\.demo|@test\.com)$/i;

/**
 * Read-only audit of database records that appear to be test or demo leftovers.
 * Never deletes or modifies any document.
 */
async function listFakeData({ setupFilePath = null } = {}) {
  const [flaggedBookings, flaggedUsers, allCategories, allUnits] = await Promise.all([
    bookingSchema
      .find({ "guest.email": TEST_EMAIL_REGEX })
      .select("_id code guest.email status unitNumber createdAt")
      .lean(),
    authSchema
      .find({ email: TEST_EMAIL_REGEX })
      .select("_id name email role approvalStatus createdAt")
      .lean(),
    categorySchema.find({}).select("_id name slug").lean(),
    unitSchema.find({}).select("_id unitNumber floor assignedTenant").lean(),
  ]);

  let extraCategories = [];
  let extraUnits = [];
  let comparedWithSetupFile = null;

  if (setupFilePath) {
    const absPath = path.resolve(setupFilePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Setup file not found: ${absPath}`);
    }
    const setupJson = JSON.parse(fs.readFileSync(absPath, "utf8"));
    comparedWithSetupFile = absPath;

    const setupCategorySlugs = new Set(
      (setupJson.categories || []).map((c) => String(c.slug || "").trim().toLowerCase()),
    );
    const setupUnitNumbers = new Set(
      (setupJson.units || []).map((u) => String(u.unitNumber || "").trim().toUpperCase()),
    );

    extraCategories = allCategories.filter(
      (c) => !setupCategorySlugs.has(String(c.slug || "").trim().toLowerCase()),
    );
    extraUnits = allUnits.filter(
      (u) => !setupUnitNumbers.has(String(u.unitNumber || "").trim().toUpperCase()),
    );
  }

  return {
    readOnly: true,
    comparedWithSetupFile,
    counts: {
      flaggedBookings: flaggedBookings.length,
      flaggedUsers: flaggedUsers.length,
      extraCategories: extraCategories.length,
      extraUnits: extraUnits.length,
    },
    flaggedBookings,
    flaggedUsers,
    extraCategories,
    extraUnits,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const setupFilePath = args.find((a) => !a.startsWith("--")) || null;

  (async () => {
    const connected = await dbConfig();
    if (!connected) {
      throw new Error("Could not connect to database");
    }
    const report = await listFakeData({ setupFilePath });
    console.log("[listFakeData]", JSON.stringify(report, null, 2));
    await mongoose.disconnect();
    process.exit(0);
  })().catch(async (err) => {
    console.error("[listFakeData] failed:", err.message);
    try {
      await mongoose.disconnect();
    } catch {
      // ignore disconnect failure
    }
    process.exit(1);
  });
}

module.exports = { listFakeData, TEST_EMAIL_REGEX };
