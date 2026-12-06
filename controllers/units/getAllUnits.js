const unitSchema = require("../../models/unitSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { parsePagination } = require("../../helpers/pagination");

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getAllUnits = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const { isBookable, category, search } = req.query;
  const filter = {};

  if (isBookable !== undefined && isBookable !== "") {
    filter.isBookable = String(isBookable).toLowerCase() === "true";
  }

  if (category) {
    filter.category = category;
  }

  if (typeof search === "string" && search.trim()) {
    filter.unitNumber = { $regex: escapeRegex(search.trim()), $options: "i" };
  }

  const total = await unitSchema.countDocuments(filter);

  const units = await unitSchema
    .find(filter)
    .populate("category", "name slug nightlyRate")
    .sort({ floorLevel: 1, unitNumber: 1 })
    .skip(skip)
    .limit(limit);

  return res.status(200).json({
    success: true,
    count: units.length,
    total,
    page,
    totalPages: Math.ceil(total / limit),
    units,
  });
});

module.exports = { getAllUnits };
