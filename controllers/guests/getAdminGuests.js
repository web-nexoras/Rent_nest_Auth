const { asyncHandler } = require("../../middlewares/asyncHandler");
const { getOrInitProperty } = require("../../helpers/property/propertyService");
const { parsePagination } = require("../../helpers/pagination");
const { aggregateGuestsFromBookings } = require("../../helpers/guests/guestService");

// GET /api/v1/guests?search&page (and /admin/guests)
const getAdminGuests = asyncHandler(async (req, res) => {
  const property = await getOrInitProperty();
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
  const search = typeof req.query?.search === "string" ? req.query.search.trim() : "";

  const allGuests = await aggregateGuestsFromBookings({
    search,
    timezone: property?.timezone || "Asia/Dhaka",
  });

  const total = allGuests.length;
  const paged = allGuests.slice(skip, skip + limit).map(({ bookings, latestActivityAt, ...summary }) => ({
    ...summary,
  }));

  return res.status(200).json({
    success: true,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit) || 1,
    guests: paged,
  });
});

module.exports = { getAdminGuests };
