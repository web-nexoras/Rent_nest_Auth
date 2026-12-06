require("dotenv").config();

const mongoose = require("mongoose");
const authSchema = require("../models/authSchema");

/**
 * Approves every verified user whose approvalStatus is not "rejected".
 * Dry-run by default; pass apply: true (or CLI --apply) to persist changes.
 */
async function approveAllVerifiedUsers({ apply = false } = {}) {
  const [totalVerified, alreadyApproved, rejectedSkipped, pendingFilter] = await Promise.all([
    authSchema.countDocuments({ isVerified: true }),
    authSchema.countDocuments({ isVerified: true, approvalStatus: "approved" }),
    authSchema.countDocuments({ isVerified: true, approvalStatus: "rejected" }),
    authSchema.countDocuments({
      isVerified: true,
      approvalStatus: { $nin: ["approved", "rejected"] },
    }),
  ]);

  let modifiedCount = 0;
  if (apply && pendingFilter > 0) {
    const res = await authSchema.updateMany(
      {
        isVerified: true,
        approvalStatus: { $nin: ["approved", "rejected"] },
      },
      { $set: { approvalStatus: "approved" } },
    );
    modifiedCount = res.modifiedCount || 0;
  }

  return {
    dryRun: !apply,
    totalVerified,
    alreadyApproved,
    rejectedSkipped,
    toApproveCount: pendingFilter,
    approvedCount: apply ? modifiedCount : 0,
  };
}

if (require.main === module) {
  (async () => {
    const apply = process.argv.includes("--apply");
    const uri = process.env.DB_URL || process.env.MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
      console.error("DB_URL / MONGO_URL / MONGODB_URI is not configured");
      process.exit(1);
    }

    await mongoose.connect(uri);
    try {
      const result = await approveAllVerifiedUsers({ apply });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await mongoose.disconnect();
    }
  })().catch((err) => {
    console.error("approveAllVerifiedUsers error:", err.message);
    process.exit(1);
  });
}

module.exports = { approveAllVerifiedUsers };
