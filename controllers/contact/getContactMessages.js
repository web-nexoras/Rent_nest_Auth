const contactMessageSchema = require("../../models/contactMessageSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const { parsePagination } = require("../../helpers/pagination");

// GET /api/v1/admin/contact-messages
const getContactMessages = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
  const filter = {};
  if (status) filter.status = String(status).trim();

  const [messages, total] = await Promise.all([
    contactMessageSchema.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    contactMessageSchema.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit) || 1,
    messages,
  });
});

module.exports = { getContactMessages };
