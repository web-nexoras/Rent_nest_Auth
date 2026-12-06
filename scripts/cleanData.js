const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");

const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const contactMessageSchema = require("../models/contactMessageSchema");
const authSchema = require("../models/authSchema");
const noticeSchema = require("../models/noticeSchema");
const maintenanceSchema = require("../models/maintenanceSchema");
const unitSchema = require("../models/unitSchema");

// Collections removed by `clean:data --yes` (transactional / operational data).
const YES_COLLECTIONS = [
  { name: "booking payments", Model: bookingPaymentSchema },
  { name: "bookings", Model: bookingSchema },
  { name: "unit nights", Model: unitNightSchema },
  { name: "contact messages", Model: contactMessageSchema },
];

// Additional collections removed only by `clean:data --all`.
const ALL_ONLY_COLLECTIONS = [
  { name: "customer accounts", Model: authSchema, filter: { role: "tenant" } },
  { name: "notices", Model: noticeSchema },
  { name: "maintenance", Model: maintenanceSchema },
];

// Never deleted: admins, properties, categories, and units.

const countDocs = async (Model, filter = {}) => Model.countDocuments(filter);
const deleteDocs = async (Model, filter = {}) => Model.deleteMany(filter);

const run = async (yes = false, all = false) => {
  const connected = await dbConfig();
  if (!connected) {
    process.exit(1);
  }

  try {
    const groups = [...YES_COLLECTIONS];
    if (all) groups.push(...ALL_ONLY_COLLECTIONS);

    const results = [];
    for (const { name, Model, filter } of groups) {
      const count = await countDocs(Model, filter || {});
      results.push({ name, count });
    }

    const unitCount = await unitSchema.countDocuments({});

    console.log("=== Rent Nest data cleanup ===");
    console.log(`Mode: ${yes ? (all ? "--yes --all" : "--yes") : "dry-run (default)"}`);
    console.log("");
    for (const { name, count } of results) {
      console.log(`${yes ? "WOULD DELETE" : "DRY-RUN"}: ${name} — ${count} document(s)`);
    }
    console.log(`Units: ${unitCount} total (units are never deleted)`);

    if (!yes) {
      console.log("");
      console.log("This was a dry run. Re-run with --yes to actually delete the data above.");
      console.log("Use --all to also delete customer accounts, notices, and maintenance.");
      await mongoose.disconnect();
      return;
    }

    // Perform deletions.
    for (const { name, Model, filter } of groups) {
      await deleteDocs(Model, filter || {});
      console.log(`Deleted: ${name}.`);
    }

    console.log("");
    console.log("Cleanup complete. Admins, properties, categories, and units were preserved.");
  } catch (err) {
    console.error("Cleanup failed:", err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

const args = process.argv.slice(2);
const yes = args.includes("--yes");
const all = args.includes("--all");

run(yes, all);
