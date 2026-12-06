const mongoose = require("mongoose");

const auditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, index: true },
    targetKey: { type: String, default: "", index: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    actorEmail: { type: String, trim: true, default: "system" },
    count: { type: Number, default: 0 },
    details: { type: mongoose.Schema.Types.Mixed, default: null },
    at: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

module.exports = mongoose.model("AuditLog", auditLogSchema);
