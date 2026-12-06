const { asyncHandler } = require("../../middlewares/asyncHandler");
const { anonymizeGuestByKey } = require("../../helpers/guests/guestService");
const { invalidateCache } = require("../../middlewares/redisCache");

// POST /api/v1/guests/:key/anonymize (and /admin/guests/:key/anonymize)
const anonymizeGuest = asyncHandler(async (req, res) => {
  const result = await anonymizeGuestByKey({
    key: req.params.key,
    actorId: req.user?._id || null,
    actorEmail: req.user?.email || "admin",
    dryRun: false,
  });

  await invalidateCache("admin", "bookings");

  return res.status(200).json({
    success: true,
    message: `Anonymized ${result.anonymizedCount} completed/final booking(s) for guest`,
    result,
  });
});

module.exports = { anonymizeGuest };
