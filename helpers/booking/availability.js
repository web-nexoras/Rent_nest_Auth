const categorySchema = require("../../models/categorySchema");
const unitSchema = require("../../models/unitSchema");
const unitNightSchema = require("../../models/unitNightSchema");
const bookingSchema = require("../../models/bookingSchema");
const { expireStaleBookings } = require("./expireBookings");
const {
  enumerateNights,
  enumerateInclusiveDates,
} = require("./dates");
const { calculateBookingPricing } = require("./pricing");

const buildCategoryFilterQuery = (categoryFilter, extra = {}) => {
  const query = { isActive: true, ...extra };
  if (categoryFilter) {
    const trimmed = String(categoryFilter).trim();
    if (/^[a-f\d]{24}$/i.test(trimmed)) {
      query._id = trimmed;
    } else {
      query.slug = trimmed.toLowerCase();
    }
  }
  return query;
};

const applyFloorFilter = (unitQuery, floorFilter) => {
  if (floorFilter === undefined || floorFilter === null || String(floorFilter).trim() === "") {
    return unitQuery;
  }
  const rawFloor = String(floorFilter).trim();
  const numericFloor = Number(rawFloor);
  if (Number.isInteger(numericFloor) && numericFloor >= 1) {
    unitQuery.floorLevel = numericFloor;
  } else {
    unitQuery.floor = new RegExp(`^${rawFloor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
  }
  return unitQuery;
};

const getAvailableUnits = async ({
  property,
  checkIn,
  checkOut,
  guests = 1,
  categoryFilter = null,
  floorFilter = null,
  skipExpire = false,
}) => {
  if (!skipExpire) {
    await expireStaleBookings();
  }

  const nights = enumerateNights(checkIn, checkOut);
  if (nights.length === 0) {
    return { units: [], categories: [], nightsCount: 0 };
  }

  const categoryQuery = buildCategoryFilterQuery(categoryFilter, {
    maxGuests: { $gte: guests },
  });

  const activeCategoriesRaw = await categorySchema
    .find(categoryQuery)
    .select("-tier")
    .lean();

  const propertyMinNights = Number(property?.minNights || 1);
  const activeCategories = activeCategoriesRaw.filter((c) => {
    const effectiveMinNights = Number(c.minNights ?? propertyMinNights);
    return nights.length >= effectiveMinNights;
  });

  if (activeCategories.length === 0) {
    return { units: [], categories: [], nightsCount: nights.length };
  }

  const categoryById = new Map(activeCategories.map((c) => [String(c._id), c]));

  const occupiedUnitIds = await unitNightSchema.distinct("unit", {
    date: { $in: nights },
  });

  const unitQuery = applyFloorFilter(
    {
      isBookable: true,
      assignedTenant: null,
      category: { $in: activeCategories.map((c) => c._id) },
      _id: { $nin: occupiedUnitIds },
    },
    floorFilter,
  );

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

// Returns every unit in active categories with live status and per-category counts (never exposes guest/booking PII)
const getUnitStatuses = async ({
  property,
  checkIn,
  checkOut,
  guests = 1,
  categoryFilter = null,
  floorFilter = null,
  skipExpire = false,
}) => {
  if (!skipExpire) {
    await expireStaleBookings();
  }

  const nights = enumerateNights(checkIn, checkOut);
  if (nights.length === 0) {
    return { unitStatuses: [], statusCounts: {} };
  }

  const categoryQuery = buildCategoryFilterQuery(categoryFilter);
  const activeCategories = await categorySchema
    .find(categoryQuery)
    .select("name slug maxGuests minNights nightlyRate weeklyDiscountPercent fortnightDiscountPercent monthlyRate")
    .lean();

  if (activeCategories.length === 0) {
    return { unitStatuses: [], statusCounts: {} };
  }

  const categoryById = new Map(activeCategories.map((c) => [String(c._id), c]));
  const statusCounts = {};
  for (const cat of activeCategories) {
    statusCounts[cat.slug] = {
      available: 0,
      held: 0,
      booked: 0,
      unavailable: 0,
      total: 0,
    };
  }

  const unitQuery = applyFloorFilter(
    { category: { $in: activeCategories.map((c) => c._id) } },
    floorFilter,
  );

  const units = await unitSchema
    .find(unitQuery)
    .select("unitNumber category floor floorLevel view isBookable assignedTenant nightlyPremium")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .lean();

  if (units.length === 0) {
    return { unitStatuses: [], statusCounts };
  }

  // Single UnitNight query for the stay range + single Booking status lookup (no per-unit queries, no PII)
  const nightRows = await unitNightSchema
    .find({
      unit: { $in: units.map((u) => u._id) },
      date: { $in: nights },
    })
    .select("unit kind booking")
    .lean();

  const bookingIds = [
    ...new Set(nightRows.filter((n) => n.booking).map((n) => String(n.booking))),
  ];
  const bookingDocs =
    bookingIds.length > 0
      ? await bookingSchema.find({ _id: { $in: bookingIds } }).select("status").lean()
      : [];
  const bookingStatusById = new Map(bookingDocs.map((b) => [String(b._id), b.status]));

  const nightsByUnit = new Map();
  for (const row of nightRows) {
    const key = String(row.unit);
    if (!nightsByUnit.has(key)) nightsByUnit.set(key, []);
    nightsByUnit.get(key).push(row);
  }

  const unitStatuses = units.map((unit) => {
    const category = categoryById.get(String(unit.category));
    const unitNights = nightsByUnit.get(String(unit._id)) || [];

    let hasBlock = false;
    let hasBooked = false;
    let hasHeld = false;

    for (const n of unitNights) {
      if (n.kind === "block") {
        hasBlock = true;
      } else if (n.booking) {
        const bStatus = bookingStatusById.get(String(n.booking));
        if (bStatus === "confirmed" || bStatus === "checked_in") {
          hasBooked = true;
        } else if (bStatus === "pending" || bStatus === "approved") {
          hasHeld = true;
        }
      }
    }

    let status = "available";
    let reason = null;
    const effectiveMinNights = Number(category.minNights ?? property?.minNights ?? 1);

    // Priority: unavailable > booked > held > available
    if (!unit.isBookable) {
      status = "unavailable";
      reason = "not_bookable";
    } else if (unit.assignedTenant) {
      status = "unavailable";
      reason = "occupied_by_tenant";
    } else if (hasBlock) {
      status = "unavailable";
      reason = "maintenance_block";
    } else if (category.maxGuests < guests) {
      status = "unavailable";
      reason = "capacity";
    } else if (effectiveMinNights > nights.length) {
      status = "unavailable";
      reason = "min_stay";
    } else if (hasBooked) {
      status = "booked";
    } else if (hasHeld) {
      status = "held";
    }

    const pricing =
      status === "available"
        ? calculateBookingPricing({
            category,
            unit,
            property,
            nights: nights.length,
          })
        : null;

    statusCounts[category.slug][status] += 1;
    statusCounts[category.slug].total += 1;

    return {
      unitId: unit._id,
      unitNumber: unit.unitNumber,
      floor: unit.floor,
      floorLevel: unit.floorLevel,
      view: unit.view,
      category: {
        _id: category._id,
        slug: category.slug,
        name: category.name,
        minNights: category.minNights ?? null,
      },
      minNights: effectiveMinNights,
      maxGuests: category.maxGuests,
      status,
      ...(reason ? { reason } : {}),
      pricing,
    };
  });

  return { unitStatuses, statusCounts };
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
  applyFloorFilter,
  getAvailableUnits,
  getUnitStatuses,
  getUnitCalendar,
};
