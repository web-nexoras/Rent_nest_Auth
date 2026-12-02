const express = require("express");
const router = express.Router();

const { getAllCategories } = require("../../controllers/categories/getAllCategories");
const { getCategoryById } = require("../../controllers/categories/getCategoryById");
const { createCategory } = require("../../controllers/categories/createCategory");
const { updateCategory } = require("../../controllers/categories/updateCategory");
const { deleteCategory } = require("../../controllers/categories/deleteCategory");
const { imageUpload } = require("../../helpers/upload");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");
const { cacheGet, clearCacheOnSuccess } = require("../../middlewares/redisCache");

const clearCategoryCache = clearCacheOnSuccess("public", "categories", "units", "admin");

router.use("/admin/categories", authMiddleware, checkActive, adminOnly);

router.get("/admin/categories", cacheGet("categories", 30), getAllCategories);
router.get("/admin/categories/:id", cacheGet("categories", 30), getCategoryById);
router.post(
  "/admin/categories",
  clearCategoryCache,
  imageUpload.array("images", 5),
  createCategory,
);
router.patch(
  "/admin/categories/:id",
  clearCategoryCache,
  imageUpload.array("images", 5),
  updateCategory,
);
router.delete("/admin/categories/:id", clearCategoryCache, deleteCategory);

module.exports = router;
