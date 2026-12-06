const mongoose = require("mongoose");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const {
  isValidDateStr,
  diffNights,
  enumerateNights,
  enumerateInclusiveDates,
} = require("../../helpers/booking/dates");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { isDuplicateKeyError } = require("../../helpers/booking/bookingUtils");
const { invalidateCache } = require("../../middlewares/redisCache");

// POST /api/v1/admin/blocks
const createMaintenanceBlock = asyncHandler(async (req, res) => {
  const { unitId, from, to, checkIn, checkOut, dates, reason = "Maintenance" } = req.body || {};

  if (!unitId || !mongoose.isValidObjectId(unitId)) {
    return res.status(400).json({ success: false, message: "Valid unitId is required" });
  }

  const unit = await unitSchema.findById(unitId).lean();
  if (!unit) {
    return res.status(404).json({ success: false, message: "Unit not found" });
  }

  let targetDates = [];
  if (Array.isArray(dates) && dates.length > 0) {
    for (const d of dates) {
      if (!isValidDateStr(d)) {
        return res.status(400).json({ success: false, message: `Invalid date: ${d}` });
      }
      targetDates.push(d.trim());
    }
    targetDates = [...new Set(targetDates)].sort();
  } else if (from && to) {
    if (!isValidDateStr(from) || !isValidDateStr(to)) {
      return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
    }
    const span = diffNights(from, to);
    if (span === null || span < 0 || span > 180) {
      return res.status(400).json({ success: false, message: "Block range must be 0 to 180 days" });
    }
    targetDates = enumerateInclusiveDates(from, to);
  } else if (checkIn && checkOut) {
    if (!isValidDateStr(checkIn) || !isValidDateStr(checkOut)) {
      return res.status(400).json({ success: false, message: "checkIn and checkOut must be YYYY-MM-DD" });
    }
    targetDates = enumerateNights(checkIn, checkOut);
  } else {
    return res.status(400).json({
      success: false,
      message: "Provide dates[], from/to, or checkIn/checkOut",
    });
  }

  if (targetDates.length === 0) {
    return res.status(400).json({ success: false, message: "No valid dates to block" });
  }

  await expireStaleBookings();

  const property = await getOrInitProperty();
  const blockDocs = targetDates.map((date) => ({
    property: unit.property || property._id,
    unit: unit._id,
    unitNumber: unit.unitNumber || "",
    date,
    booking: null,
    kind: "block",
    blockReason: String(reason || "Maintenance").trim(),
  }));

  try {
    const inserted = await unitNightSchema.insertMany(blockDocs, { ordered: false });
    await invalidateCache("admin", "units", "public");
    return res.status(201).json({
      success: true,
      message: `Blocked ${inserted.length} night(s) for unit ${unit.unitNumber}`,
      blocks: inserted,
    });
  } catch (err) {
    const insertedIds = err.insertedDocs?.map((d) => d._id) || [];
    if (insertedIds.length > 0) {
      await unitNightSchema.deleteMany({ _id: { $in: insertedIds }, kind: "block" });
    }

    if (isDuplicateKeyError(err)) {
      const conflicts = await unitNightSchema
        .find({ unit: unit._id, date: { $in: targetDates } })
        .select("date kind -_id")
        .sort({ date: 1 })
        .lean();
      return res.status(409).json({
        success: false,
        message: "Some dates are already occupied or blocked",
        conflicts,
      });
    }
    throw err;
  }
});

module.exports = { createMaintenanceBlock };
