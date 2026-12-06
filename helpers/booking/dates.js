const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const parseDateParts = (dateStr) => {
  if (typeof dateStr !== "string" || !DATE_REGEX.test(dateStr.trim())) return null;
  const [y, m, d] = dateStr.trim().split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== m - 1 ||
    utc.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d, utc };
};

const isValidDateStr = (dateStr) => parseDateParts(dateStr) !== null;

const formatUtcDate = (utcDate) => {
  const y = utcDate.getUTCFullYear();
  const m = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utcDate.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const addDays = (dateStr, days) => {
  const parts = parseDateParts(dateStr);
  if (!parts) return null;
  const next = new Date(parts.utc.getTime() + days * 24 * 60 * 60 * 1000);
  return formatUtcDate(next);
};

const getTodayInTimezone = (timezone = "Asia/Dhaka", now = new Date()) => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return formatUtcDate(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
  }
};

const diffNights = (checkIn, checkOut) => {
  const start = parseDateParts(checkIn);
  const end = parseDateParts(checkOut);
  if (!start || !end) return null;
  return Math.round((end.utc.getTime() - start.utc.getTime()) / (24 * 60 * 60 * 1000));
};

// Returns [checkIn, ..., day before checkOut] so checkOut day allows a new check-in
const enumerateNights = (checkIn, checkOut) => {
  const nights = diffNights(checkIn, checkOut);
  if (!Number.isInteger(nights) || nights <= 0) return [];
  const dates = [];
  for (let i = 0; i < nights; i += 1) {
    dates.push(addDays(checkIn, i));
  }
  return dates;
};

// Returns inclusive list of YYYY-MM-DD dates [from, ..., to]
const enumerateInclusiveDates = (from, to) => {
  const days = diffNights(from, to);
  if (!Number.isInteger(days) || days < 0) return [];
  const dates = [];
  for (let i = 0; i <= days; i += 1) {
    dates.push(addDays(from, i));
  }
  return dates;
};

const validateStayDates = ({ checkIn, checkOut, property, category = null, allowPast = false }) => {
  if (!isValidDateStr(checkIn) || !isValidDateStr(checkOut)) {
    return { error: "checkIn and checkOut must be valid dates in YYYY-MM-DD format" };
  }

  const nights = diffNights(checkIn, checkOut);
  if (!Number.isInteger(nights) || nights <= 0) {
    return { error: "checkOut must be at least 1 night after checkIn" };
  }

  const timezone = property?.timezone || "Asia/Dhaka";
  const today = getTodayInTimezone(timezone);

  if (!allowPast && checkIn < today) {
    return { error: `checkIn cannot be in the past (today in ${timezone} is ${today})` };
  }

  const minNights = Number(category?.minNights ?? property?.minNights ?? 1);
  const maxNights = Number(property?.maxNights || 90);

  if (nights < minNights) {
    return {
      error: `Minimum stay${category?.name ? ` for ${category.name}` : ""} is ${minNights} night(s)`,
    };
  }

  if (nights > maxNights) {
    return { error: `Maximum stay is ${maxNights} night(s)` };
  }

  return { checkIn: checkIn.trim(), checkOut: checkOut.trim(), nights, today, minNights };
};

module.exports = {
  isValidDateStr,
  addDays,
  getTodayInTimezone,
  diffNights,
  enumerateNights,
  enumerateInclusiveDates,
  validateStayDates,
};
