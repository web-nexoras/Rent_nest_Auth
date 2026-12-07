const bookingSchema = require("../../models/bookingSchema");
const { getOrInitProperty } = require("../property/propertyService");
const { getZonedDateTimeUtcMs } = require("./dates");
const { signStatusToken } = require("./statusToken");

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

const computeOverdueInfo = ({ booking, property, now = new Date() }) => {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const timezone = property?.timezone || booking?.property?.timezone || "Asia/Dhaka";
  const checkOutTime = property?.checkOutTime || booking?.property?.checkOutTime || "11:00";

  const checkOutMs = getZonedDateTimeUtcMs({
    dateStr: booking.checkOut,
    timeStr: checkOutTime,
    timezone,
    fallbackTime: "11:00",
  });

  const isActive = booking.status === "confirmed" || booking.status === "checked_in";
  const overdue = Boolean(isActive && checkOutMs !== null && nowMs > checkOutMs);
  const overdueMinutes = overdue ? Math.max(1, Math.floor((nowMs - checkOutMs) / 60000)) : 0;

  return { overdue, overdueMinutes, checkOutMs };
};

const computeStayDetails = ({ booking, property, now = new Date() }) => {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const timezone = property?.timezone || "Asia/Dhaka";
  const checkInTime = property?.checkInTime || "14:00";
  const checkOutTime = property?.checkOutTime || "11:00";

  const checkInMs = getZonedDateTimeUtcMs({
    dateStr: booking.checkIn,
    timeStr: checkInTime,
    timezone,
    fallbackTime: "14:00",
  });
  const checkOutMs = getZonedDateTimeUtcMs({
    dateStr: booking.checkOut,
    timeStr: checkOutTime,
    timezone,
    fallbackTime: "11:00",
  });

  const isActive = booking.status === "confirmed" || booking.status === "checked_in";
  const overdue = Boolean(isActive && checkOutMs !== null && nowMs > checkOutMs);
  const overdueMinutes = overdue ? Math.max(1, Math.floor((nowMs - checkOutMs) / 60000)) : 0;
  const isCoveringNow = Boolean(
    isActive &&
      (booking.status === "checked_in" || (checkInMs !== null && nowMs >= checkInMs)) &&
      (checkOutMs === null || nowMs <= checkOutMs),
  );

  let stayState = "upcoming";
  if (["cancelled", "rejected", "expired"].includes(booking.status)) {
    stayState = "cancelled";
  } else if (booking.status === "completed") {
    stayState = "completed";
  } else if (overdue) {
    stayState = "overdue";
  } else if (
    isActive &&
    checkInMs !== null &&
    checkOutMs !== null &&
    nowMs >= checkInMs &&
    nowMs <= checkOutMs &&
    checkOutMs - nowMs <= TWO_HOURS_MS
  ) {
    stayState = "checkout_due";
  } else if (
    isActive &&
    (booking.status === "checked_in" || (checkInMs !== null && nowMs >= checkInMs)) &&
    (checkOutMs === null || nowMs <= checkOutMs)
  ) {
    stayState = "in_stay";
  }

  let statusToken = null;
  try {
    statusToken = signStatusToken(booking.code);
  } catch {
    statusToken = null;
  }

  return {
    _id: booking._id,
    code: booking.code,
    status: booking.status,
    unit: booking.unit || null,
    unitNumber: booking.unit?.unitNumber || booking.unitNumber || "",
    floor: booking.unit?.floor || booking.floor || "",
    category: booking.category || null,
    categoryName: booking.category?.name || booking.categoryName || "",
    checkInDate: booking.checkIn,
    checkOutDate: booking.checkOut,
    checkIn: checkInMs !== null ? new Date(checkInMs).toISOString() : null,
    checkOut: checkOutMs !== null ? new Date(checkOutMs).toISOString() : null,
    checkInTime,
    checkOutTime,
    timezone,
    nights: booking.nights,
    adults: booking.adults,
    children: booking.children || 0,
    guests: Number(booking.adults || 1) + Number(booking.children || 0),
    totals: booking.pricing,
    pricing: booking.pricing,
    paymentStatus: booking.paymentStatus,
    expiresAt: booking.expiresAt || null,
    stayState,
    overdue,
    overdueMinutes,
    isCoveringNow,
    statusToken,
    createdAt: booking.createdAt,
  };
};

const buildUserBookingsFilter = ({ userId, email }) => {
  const cleanEmail = String(email || "").trim().toLowerCase();
  return cleanEmail
    ? { $or: [{ user: userId }, { "guest.email": cleanEmail }] }
    : { user: userId };
};

const getAccountStaySummary = async ({ userId, email, now = new Date() }) => {
  const [property, bookings] = await Promise.all([
    getOrInitProperty(),
    bookingSchema
      .find(buildUserBookingsFilter({ userId, email }))
      .populate("unit", "unitNumber floor floorLevel view images bedrooms sizeSqft description")
      .populate("category", "name slug images bedrooms bathrooms maxGuests amenities")
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  const current = [];
  const upcoming = [];
  const past = [];
  let hasCoveringStay = false;

  for (const booking of bookings) {
    const item = computeStayDetails({ booking, property, now });
    if (item.isCoveringNow) hasCoveringStay = true;

    if (item.stayState === "completed" || item.stayState === "cancelled") {
      past.push(item);
    } else if (
      item.stayState === "in_stay" ||
      item.stayState === "checkout_due" ||
      item.stayState === "overdue"
    ) {
      current.push(item);
    } else {
      upcoming.push(item);
    }
  }

  upcoming.sort((a, b) => (a.checkInDate < b.checkInDate ? -1 : a.checkInDate > b.checkInDate ? 1 : 0));
  current.sort((a, b) => (a.checkOutDate < b.checkOutDate ? -1 : a.checkOutDate > b.checkOutDate ? 1 : 0));

  return {
    timezone: property.timezone || "Asia/Dhaka",
    checkInTime: property.checkInTime || "14:00",
    checkOutTime: property.checkOutTime || "11:00",
    current,
    upcoming,
    past,
    features: {
      maintenance: hasCoveringStay,
      notices: hasCoveringStay,
    },
  };
};

const getActiveStayBooking = async ({ userId, email, now = new Date() }) => {
  const [property, bookings] = await Promise.all([
    getOrInitProperty(),
    bookingSchema
      .find({
        ...buildUserBookingsFilter({ userId, email }),
        status: { $in: ["confirmed", "checked_in"] },
      })
      .sort({ checkIn: 1 })
      .lean(),
  ]);

  for (const booking of bookings) {
    const details = computeStayDetails({ booking, property, now });
    if (details.isCoveringNow) {
      return booking;
    }
  }
  return null;
};

module.exports = {
  computeOverdueInfo,
  computeStayDetails,
  getAccountStaySummary,
  getActiveStayBooking,
};
