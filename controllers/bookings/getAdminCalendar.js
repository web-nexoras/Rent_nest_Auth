const mongoose = require("mongoose");
const unitSchema = require("../../models/unitSchema");
const categorySchema = require("../../models/categorySchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const {
  isValidDateStr,
  diffNights,
  enumerateInclusiveDates,
  getTodayInTimezone,
  addDays,
} = require("../../helpers/booking/dates");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { applyFloorFilter } = require("../../helpers/booking/availability");
const { computeOverdueInfo } = require("../../helpers/booking/stayService");

// GET /api/v1/admin/calendar?from&to&category&floor
const getAdminCalendar = asyncHandler(async (req, res) => {
  await expireStaleBookings();

  const property = await getOrInitProperty();
  const today = getTodayInTimezone(property.timezone);
  const from = req.query.from ? String(req.query.from).trim() : today;
  const to = req.query.to ? String(req.query.to).trim() : addDays(from, 30);

  if (!isValidDateStr(from) || !isValidDateStr(to)) {
    return res.status(400).json({ success: false, message: "from and to must be YYYY-MM-DD" });
  }
  const span = diffNights(from, to);
  if (span === null || span < 0 || span > 90) {
    return res.status(400).json({ success: false, message: "Admin calendar range must be 0 to 90 days" });
  }

  const unitFilter = {};
  if (req.query.category) {
    const catParam = String(req.query.category).trim();
    if (mongoose.isValidObjectId(catParam)) {
      unitFilter.category = catParam;
    } else {
      const cat = await categorySchema.findOne({ slug: catParam.toLowerCase() }).select("_id").lean();
      if (!cat) {
        return res.status(200).json({
          success: true,
          from,
          to,
          units: [],
        });
      }
      unitFilter.category = cat._id;
    }
  }
  if (req.query.floor) {
    applyFloorFilter(unitFilter, req.query.floor);
  }

  const units = await unitSchema
    .find(unitFilter)
    .populate("category", "name slug")
    .select("unitNumber floor floorLevel view isBookable category")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .lean();

  const nightDocs = await unitNightSchema
    .find({
      unit: { $in: units.map((u) => u._id) },
      date: { $gte: from, $lte: to },
    })
    .populate("booking", "code status guest checkIn checkOut")
    .lean();

  const INACTIVE_STATUSES = new Set(["cancelled", "rejected", "expired", "completed"]);
  const staleNightIds = [];
  const nightsByUnit = new Map();
  for (const n of nightDocs) {
    if (n.kind === "booking") {
      const st = n.booking?.status;
      if (!n.booking || INACTIVE_STATUSES.has(st)) {
        staleNightIds.push(n._id);
        continue;
      }
    }
    const key = String(n.unit);
    if (!nightsByUnit.has(key)) nightsByUnit.set(key, new Map());
    nightsByUnit.get(key).set(n.date, n);
  }

  if (staleNightIds.length > 0) {
    unitNightSchema.deleteMany({ _id: { $in: staleNightIds } }).catch(() => {});
  }

  const now = new Date();
  const dates = enumerateInclusiveDates(from, to);
  const matrix = units.map((unit) => {
    const unitMap = nightsByUnit.get(String(unit._id)) || new Map();
    const days = dates.map((date) => {
      if (!unit.isBookable) {
        return {
          date,
          status: "unavailable",
          reason: "not_bookable",
        };
      }
      const entry = unitMap.get(date);
      if (!entry) return { date, status: "available" };
      if (entry.kind === "block") {
        return {
          date,
          status: "unavailable",
          kind: "block",
          blockId: entry._id,
          blockReason: entry.blockReason,
        };
      }
      const st = entry.booking?.status;
      const overdueInfo = entry.booking
        ? computeOverdueInfo({ booking: entry.booking, property, now })
        : { overdue: false, overdueMinutes: 0 };
      return {
        date,
        status: st === "pending" || st === "approved" ? "held" : "booked",
        kind: "booking",
        bookingId: entry.booking?._id,
        bookingCode: entry.booking?.code,
        bookingStatus: st,
        guestName: entry.booking?.guest?.name,
        overdue: overdueInfo.overdue,
        overdueMinutes: overdueInfo.overdueMinutes,
      };
    });

    return {
      _id: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      category: unit.category,
      isBookable: Boolean(unit.isBookable),
      days,
    };
  });

  return res.status(200).json({
    success: true,
    from,
    to,
    dates,
    units: matrix,
  });
});

module.exports = { getAdminCalendar };
