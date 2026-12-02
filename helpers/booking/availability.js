const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const { expireStaleBookings } = require("./expireBookings");
const {
  enumerateNights,
  enumerateInclusiveDates,
} = require("./dates");
const { calculateBookingPricing } = require("./pricing");

const getAvailableUnits = async ({
  property,
  checkIn,
  checkOut,
  guests = 1,
  categoryFilter = null,
  floorFilter = null,
}) => {
  await expireStaleBookings();

  const nights = enumerateNights(checkIn, checkOut);
  if (nights.length === 0) {
    return { units: [], categories: [], nightsCount: 0 };
  }

  const categoryQuery = { isActive: true, maxGuests: { $gte: guests } };
  if (categoryFilter) {
    const trimmed = String(categoryFilter).trim();
    if (/^[a-f\d]{24}$/i.test(trimmed)) {
      categoryQuery._id = trimmed;
    } else {
      categoryQuery.slug = trimmed.toLowerCase();
    }
  }

  const activeCategories = await categorySchema
    .find(categoryQuery)
    .select("-tier")
    .lean();

  if (activeCategories.length === 0) {
    return { units: [], categories: [], nightsCount: nights.length };
  }

  const categoryById = new Map(activeCategories.map((c) => [String(c._id), c]));

  const occupiedUnitIds = await unitNightSchema.distinct("unit", {
    date: { $in: nights },
  });

  const unitQuery = {
    isBookable: true,
    assignedTenant: null,
    category: { $in: activeCategories.map((c) => c._id) },
    _id: { $nin: occupiedUnitIds },
  };

  if (floorFilter !== undefined && floorFilter !== null && String(floorFilter).trim() !== "") {
    const rawFloor = String(floorFilter).trim();
    const numericFloor = Number(rawFloor);
    if (Number.isInteger(numericFloor) && numericFloor >= 1) {
      unitQuery.floorLevel = numericFloor;
    } else {
      unitQuery.floor = new RegExp(`^${rawFloor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
    }
  }

  const availableUnits = await unitSchema
    .find(unitQuery)
    .select("unitNumber category floor floorLevel view nightlyPremium sizeSqft bedrooms images description")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .lean();

  const pricedUnits = availableUnits.map((unit) => {
    const category = categoryById.get(String(unit.category));
    const quote = calculateBookingPricing({
      category,
      unit,
      property,
      nights: nights.length,
    });
    return {
      ...unit,
      categoryName: category.name,
      categorySlug: category.slug,
      maxGuests: category.maxGuests,
      pricing: quote,
    };
  });

  const groupedByCategory = activeCategories.map((cat) => {
    const matchingUnits = pricedUnits.filter((u) => String(u.category) === String(cat._id));
    return {
      ...cat,
      availableCount: matchingUnits.length,
      units: matchingUnits,
    };
  });

  return {
    nightsCount: nights.length,
    totalAvailableUnits: pricedUnits.length,
    categories: groupedByCategory,
    units: pricedUnits,
  };
};

const getUnitCalendar = async ({ unit, from, to }) => {
  await expireStaleBookings();

  const dates = enumerateInclusiveDates(from, to);
  if (dates.length === 0) {
    return [];
  }

  if (!unit.isBookable || unit.assignedTenant) {
    return dates.map((date) => ({
      date,
      status: "unavailable",
      reason: unit.assignedTenant ? "occupied_by_tenant" : "not_bookable",
    }));
  }

  const nightDocs = await unitNightSchema
    .find({
      unit: unit._id,
      date: { $gte: from, $lte: to },
    })
    .populate("booking", "status")
    .lean();

  const byDate = new Map(nightDocs.map((doc) => [doc.date, doc]));

  return dates.map((date) => {
    const entry = byDate.get(date);
    if (!entry) {
      return { date, status: "available" };
    }
    if (entry.kind === "block") {
      return { date, status: "unavailable", reason: "maintenance_block" };
    }
    const bookingStatus = entry.booking?.status;
    if (bookingStatus === "pending" || bookingStatus === "approved") {
      return { date, status: "held" };
    }
    if (bookingStatus === "confirmed" || bookingStatus === "checked_in") {
      return { date, status: "booked" };
    }
    return { date, status: "available" };
  });
};

module.exports = {
  getAvailableUnits,
  getUnitCalendar,
};
