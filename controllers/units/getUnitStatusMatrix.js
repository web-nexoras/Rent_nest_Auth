const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const bookingSchema = require("../../models/bookingSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { getTodayInTimezone, isValidDateStr } = require("../../helpers/booking/dates");

/**
 * Live unit matrix derived from Unit + UnitNight + Booking for the target date (defaults to today).
 * Status per unit: available | held | booked | in_stay | maintenance
 */
const getUnitStatusMatrix = asyncHandler(async (req, res) => {
  await expireStaleBookings();
  const property = await getOrInitProperty();
  const tz = property.timezone || "Asia/Dhaka";
  const today = getTodayInTimezone(tz);
  const date =
    typeof req.query.date === "string" && isValidDateStr(req.query.date.trim())
      ? req.query.date.trim()
      : today;

  const [units, nightsOnDate, activeInStayBookings] = await Promise.all([
    unitSchema
      .find({})
      .populate("category", "name slug nightlyRate")
      .lean(),
    unitNightSchema
      .find({ date })
      .populate({
        path: "booking",
        select: "code status guest.name checkIn checkOut nights paymentStatus pricing.total",
      })
      .lean(),
    bookingSchema
      .find({
        status: "checked_in",
        checkIn: { $lte: date },
      })
      .select("unit code status guest.name checkIn checkOut nights paymentStatus pricing.total")
      .lean(),
  ]);

  units.sort((a, b) =>
    String(a.unitNumber).localeCompare(String(b.unitNumber), undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );

  const nightByUnit = new Map();
  for (const row of nightsOnDate) {
    nightByUnit.set(String(row.unit), row);
  }
  const inStayByUnit = new Map();
  for (const b of activeInStayBookings) {
    if (b.unit) inStayByUnit.set(String(b.unit), b);
  }

  const counts = {
    available: 0,
    held: 0,
    booked: 0,
    in_stay: 0,
    maintenance: 0,
  };

  const matrix = units.map((unit) => {
    const unitId = String(unit._id);
    const night = nightByUnit.get(unitId) || null;
    const inStayBooking = inStayByUnit.get(unitId) || null;
    const nightBooking = night?.kind === "booking" ? night.booking : null;

    let status = "available";
    let reason = null;
    let activeBooking = null;
    let blockReason = null;

    if (!unit.isBookable || night?.kind === "block") {
      status = "maintenance";
      reason = !unit.isBookable ? "not_bookable" : "maintenance_block";
      blockReason = night?.blockReason || (!unit.isBookable ? "Disabled" : "Maintenance");
    } else if (inStayBooking || nightBooking?.status === "checked_in") {
      status = "in_stay";
      activeBooking = inStayBooking || nightBooking;
    } else if (nightBooking?.status === "confirmed") {
      status = "booked";
      activeBooking = nightBooking;
    } else if (nightBooking?.status === "approved" || nightBooking?.status === "pending") {
      status = "held";
      activeBooking = nightBooking;
    }

    counts[status] += 1;

    return {
      ...unit,
      status,
      occupancyStatus: status,
      reason,
      blockReason,
      booking: activeBooking
        ? {
            _id: activeBooking._id,
            code: activeBooking.code,
            status: activeBooking.status,
            guestName: activeBooking.guest?.name || "",
            checkIn: activeBooking.checkIn,
            checkOut: activeBooking.checkOut,
            nights: activeBooking.nights,
            paymentStatus: activeBooking.paymentStatus,
            total: activeBooking.pricing?.total || 0,
          }
        : null,
    };
  });

  return res.status(200).json({
    success: true,
    date,
    summary: {
      totalUnits: units.length,
      availableUnits: counts.available,
      heldUnits: counts.held,
      bookedUnits: counts.booked,
      inStayUnits: counts.in_stay,
      maintenanceUnits: counts.maintenance,
      vacantUnits: counts.available,
      occupiedUnits: counts.in_stay + counts.booked,
    },
    units: matrix,
  });
});

module.exports = { getUnitStatusMatrix };
