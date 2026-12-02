const mongoose = require("mongoose");
const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { isValidDateStr, diffNights, getTodayInTimezone, addDays } = require("../../helpers/booking/dates");
const { getUnitCalendar } = require("../../helpers/booking/availability");

// GET /api/v1/public/units/:id/calendar?from&to
const getPublicUnitCalendar = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, message: "Invalid unit ID" });
  }

  const unit = await unitSchema
    .findById(id)
    .select("unitNumber floor floorLevel view isBookable assignedTenant category")
    .lean();

  if (!unit) {
    return res.status(404).json({ success: false, message: "Unit not found" });
  }

  const property = await getOrInitProperty();
  const today = getTodayInTimezone(property.timezone);
  const from = req.query.from ? String(req.query.from).trim() : today;
  const to = req.query.to ? String(req.query.to).trim() : addDays(from, 30);

  if (!isValidDateStr(from) || !isValidDateStr(to)) {
    return res.status(400).json({
      success: false,
      message: "from and to must be valid YYYY-MM-DD dates",
    });
  }

  const span = diffNights(from, to);
  if (span === null || span < 0 || span > 180) {
    return res.status(400).json({
      success: false,
      message: "Calendar range must be between 0 and 180 days",
    });
  }

  const days = await getUnitCalendar({ unit, from, to });

  return res.status(200).json({
    success: true,
    unit: {
      _id: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      view: unit.view,
      isBookable: unit.isBookable && !unit.assignedTenant,
    },
    from,
    to,
    days,
  });
});

module.exports = { getPublicUnitCalendar };
