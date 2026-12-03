const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { validateStayDates } = require("../../helpers/booking/dates");
const { expireStaleBookings } = require("../../helpers/booking/expireBookings");
const { getAvailableUnits, getUnitStatuses } = require("../../helpers/booking/availability");
const { parseNumber } = require("../../helpers/numbers");

// GET /api/v1/public/availability?checkIn&checkOut&guests&category&floor
const checkAvailability = asyncHandler(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");

  const { checkIn, checkOut, guests = 1, category, floor } = req.query;
  const property = await getOrInitProperty();

  const dateCheck = validateStayDates({ checkIn, checkOut, property });
  if (dateCheck.error) {
    return res.status(400).json({ success: false, message: dateCheck.error });
  }

  const parsedGuests = parseNumber(guests, "guests", { min: 1, integer: true });
  if (parsedGuests.error) {
    return res.status(400).json({ success: false, message: parsedGuests.error });
  }

  const guestsCount = parsedGuests.value || 1;
  await expireStaleBookings();

  const [availableResult, statusResult] = await Promise.all([
    getAvailableUnits({
      property,
      checkIn: dateCheck.checkIn,
      checkOut: dateCheck.checkOut,
      guests: guestsCount,
      categoryFilter: category,
      floorFilter: floor,
      skipExpire: true,
    }),
    getUnitStatuses({
      property,
      checkIn: dateCheck.checkIn,
      checkOut: dateCheck.checkOut,
      guests: guestsCount,
      categoryFilter: category,
      floorFilter: floor,
      skipExpire: true,
    }),
  ]);

  return res.status(200).json({
    success: true,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    guests: guestsCount,
    ...availableResult,
    ...statusResult,
  });
});

module.exports = { checkAvailability };
