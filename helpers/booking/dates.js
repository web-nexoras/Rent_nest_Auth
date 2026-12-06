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

const TIME_FORMAT_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const getZonedDateTimeParts = (date, timezone) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const lookup = {};
  for (const part of parts) {
    if (part.type !== "literal") lookup[part.type] = Number(part.value);
  }
  return lookup;
};

/**
 * Converts (YYYY-MM-DD date + HH:MM time) in the given IANA timezone to UTC ms.
 */
const getZonedDateTimeUtcMs = ({ dateStr, timeStr = "00:00", timezone = "Asia/Dhaka", fallbackTime = "00:00" }) => {
  const parts = parseDateParts(dateStr);
  if (!parts) return null;

  const cleanTime = TIME_FORMAT_REGEX.test(timeStr || "") ? timeStr : fallbackTime;
  const [hour, minute] = cleanTime.split(":").map(Number);
  const tz = timezone || "Asia/Dhaka";
  const targetAsUtcMs = Date.UTC(parts.y, parts.m - 1, parts.d, hour, minute, 0, 0);

  const resolveInZone = (zoneName) => {
    const p = getZonedDateTimeParts(new Date(targetAsUtcMs), zoneName);
    const zonedAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, 0, 0);
    let candidate = targetAsUtcMs - (zonedAsUtcMs - targetAsUtcMs);
    const checkParts = getZonedDateTimeParts(new Date(candidate), zoneName);
    const checkAsUtcMs = Date.UTC(
      checkParts.year,
      checkParts.month - 1,
      checkParts.day,
      checkParts.hour === 24 ? 0 : checkParts.hour,
      checkParts.minute,
      0,
      0,
    );
    candidate -= checkAsUtcMs - targetAsUtcMs;
    return candidate;
  };

  try {
    return resolveInZone(tz);
  } catch {
    return resolveInZone("Asia/Dhaka");
  }
};

const toZonedIsoString = (opts) => {
  const ms = getZonedDateTimeUtcMs(opts);
  return ms !== null ? new Date(ms).toISOString() : null;
};

module.exports = {
  isValidDateStr,
  addDays,
  getTodayInTimezone,
  diffNights,
  enumerateNights,
  enumerateInclusiveDates,
  validateStayDates,
  getZonedDateTimeUtcMs,
  toZonedIsoString,
};
