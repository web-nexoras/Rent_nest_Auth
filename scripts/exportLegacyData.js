require("dotenv").config();

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");

const authSchema = require("../models/authSchema");
const unitSchema = require("../models/unitSchema");
const paymentSchema = require("../models/paymentSchema");
const rentReminderSchema = require("../models/rentReminderSchema");
const maintenanceSchema = require("../models/maintenanceSchema");
const noticeSchema = require("../models/noticeSchema");

/**
 * Read-only backup export before removing the legacy tenant & rent modules.
 * Writes sanitized JSON snapshots under ./legacy-export/.
 */
async function exportLegacyData({ outDir = path.join(process.cwd(), "legacy-export") } = {}) {
  fs.mkdirSync(outDir, { recursive: true });

  const [tenants, assignedUnits, payments, rentReminders, maintenance, notices] = await Promise.all([
    authSchema
      .find({ role: "tenant" })
      .select("-password -otp -otpExpiry -resetPasswordToken -resetPasswordExpiry")
      .lean(),
    unitSchema
      .find({
        $or: [
          { assignedTenant: { $ne: null } },
          { assignedMonth: { $ne: null } },
          { status: "occupied" },
        ],
      })
      .lean(),
    paymentSchema.find({}).lean(),
    rentReminderSchema.find({}).lean(),
    maintenanceSchema.find({}).lean(),
    noticeSchema.find({}).lean(),
  ]);

  const files = [
    { name: "tenant-users.json", data: tenants },
    { name: "assigned-units.json", data: assignedUnits },
    { name: "rent-payments.json", data: payments },
    { name: "rent-reminders.json", data: rentReminders },
    { name: "maintenance.json", data: maintenance },
    { name: "notices.json", data: notices },
  ];

  const counts = {};
  for (const file of files) {
    fs.writeFileSync(path.join(outDir, file.name), JSON.stringify(file.data, null, 2), "utf8");
    counts[file.name] = file.data.length;
  }

  return { outDir, counts };
}

if (require.main === module) {
  (async () => {
    const uri = process.env.DB_URL || process.env.MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
      console.error("DB_URL / MONGO_URL / MONGODB_URI is not configured");
      process.exit(1);
    }

    await mongoose.connect(uri);
    try {
      const result = await exportLegacyData();
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await mongoose.disconnect();
    }
  })().catch((err) => {
    console.error("exportLegacyData error:", err.message);
    process.exit(1);
  });
}

module.exports = { exportLegacyData };
