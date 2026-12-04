const mongoose = require("mongoose");
const dbConfig = require("../configs/dbConfig");

const paymentSchema = require("../models/paymentSchema");
const bookingPaymentSchema = require("../models/bookingPaymentSchema");
const bookingSchema = require("../models/bookingSchema");
const unitNightSchema = require("../models/unitNightSchema");
const rentReminderSchema = require("../models/rentReminderSchema");
const contactMessageSchema = require("../models/contactMessageSchema");
const authSchema = require("../models/authSchema");
const noticeSchema = require("../models/noticeSchema");
const maintenanceSchema = require("../models/maintenanceSchema");
const unitSchema = require("../models/unitSchema");

// Collections removed by `clean:data --yes` (transactional / operational data).
const YES_COLLECTIONS = [
  { name: "payments", Model: paymentSchema },
  { name: "booking payments", Model: bookingPaymentSchema },
  { name: "bookings", Model: bookingSchema },
  { name: "unit nights", Model: unitNightSchema },
  { name: "rent reminders", Model: rentReminderSchema },
  { name: "contact messages", Model: contactMessageSchema },
];

// Additional collections removed only by `clean:data --all`.
const ALL_ONLY_COLLECTIONS = [
  { name: "tenants", Model: authSchema, filter: { role: "tenant" } },
  { name: "notices", Model: noticeSchema },
  { name: "maintenance", Model: maintenanceSchema },
];

// Never deleted: admins, properties, categories, and the 48 units. Units are
// only marked vacant (assignedTenant cleared) by --all.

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

    // Unit vacancy count (not deleted, only reported).
    const unitCount = await unitSchema.countDocuments({});
    const occupiedUnits = await unitSchema.countDocuments({ assignedTenant: { $ne: null } });

    console.log("=== Rent Nest data cleanup ===");
    console.log(`Mode: ${yes ? (all ? "--yes --all" : "--yes") : "dry-run (default)"}`);
    console.log("");
    for (const { name, count } of results) {
      console.log(`${yes ? "WOULD DELETE" : "DRY-RUN"}: ${name} — ${count} document(s)`);
    }
    console.log(`Units: ${unitCount} total, ${occupiedUnits} occupied (units are never deleted; --all marks them vacant)`);

    if (!yes) {
      console.log("");
      console.log("This was a dry run. Re-run with --yes to actually delete the data above.");
      console.log("Use --all to also delete tenants, notices, and maintenance and mark all units vacant.");
      await mongoose.disconnect();
      return;
    }

    // Perform deletions.
    for (const { name, Model, filter } of groups) {
      await deleteDocs(Model, filter || {});
      console.log(`Deleted: ${name}.`);
    }

    if (all) {
      // Mark every unit vacant without deleting units (the 48 units are kept).
      await unitSchema.updateMany({}, { assignedTenant: null, assignedMonth: null, status: "vacant" });
      console.log("Marked all units vacant (units kept).");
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
