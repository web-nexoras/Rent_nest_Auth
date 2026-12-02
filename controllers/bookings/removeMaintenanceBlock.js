const mongoose = require("mongoose");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { isValidDateStr } = require("../../helpers/booking/dates");
const { invalidateCache } = require("../../middlewares/redisCache");

// DELETE /api/v1/admin/blocks OR /api/v1/admin/blocks/:id
const removeMaintenanceBlock = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (id) {
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: "Invalid block ID" });
    }
    const deleted = await unitNightSchema.findOneAndDelete({ _id: id, kind: "block" });
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Maintenance block not found" });
    }
    await invalidateCache("admin", "units", "public");
    return res.status(200).json({ success: true, message: "Maintenance block removed" });
  }

  const source = { ...(req.query || {}), ...(req.body || {}) };
  const { unitId, from, to, dates } = source;
  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({ success: false, message: "Valid unitId is required" });
  }

  const filter = { unit: unitId, kind: "block" };
  if (Array.isArray(dates) && dates.length > 0) {
    filter.date = { $in: dates.map((d) => String(d).trim()) };
  } else if (from && to && isValidDateStr(from) && isValidDateStr(to)) {
    filter.date = { $gte: from, $lte: to };
  } else {
    return res.status(400).json({
      success: false,
      message: "Provide block id, dates[], or from & to range",
    });
  }

  const result = await unitNightSchema.deleteMany(filter);
  await invalidateCache("admin", "units", "public");

  return res.status(200).json({
    success: true,
    message: `Removed ${result.deletedCount} maintenance block(s)`,
    deletedCount: result.deletedCount,
  });
});

module.exports = { removeMaintenanceBlock };
