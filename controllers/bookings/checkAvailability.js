const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { validateStayDates } = require("../../helpers/booking/dates");
const { getAvailableUnits } = require("../../helpers/booking/availability");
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

  const result = await getAvailableUnits({
    property,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    guests: parsedGuests.value || 1,
    categoryFilter: category,
    floorFilter: floor,
  });

  return res.status(200).json({
    success: true,
    checkIn: dateCheck.checkIn,
    checkOut: dateCheck.checkOut,
    guests: parsedGuests.value || 1,
    ...result,
  });
});

module.exports = { checkAvailability };
