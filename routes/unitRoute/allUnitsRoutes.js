const express = require("express");
const router = express.Router();
const { imageUpload } = require("../../helpers/upload");
const { createUnit } = require("../../controllers/units/createUnit");
const { getAllUnits } = require("../../controllers/units/getAllUnits");
const { getSingleUnit } = require("../../controllers/units/getSingleUnit");
const { deleteUnit } = require("../../controllers/units/deleteUnit");
const { updateUnit } = require("../../controllers/units/updateUnit");
const { seedBuildingUnits } = require("../../controllers/units/seedBuildingUnits");
const { getUnitStatusMatrix } = require("../../controllers/units/getUnitStatusMatrix");

const { adminOnly } = require("../../middlewares/adminOnly");
const { cacheGet, clearCacheOnSuccess } = require("../../middlewares/redisCache");

const clearUnitCache = clearCacheOnSuccess("admin", "units", "public");

router.post("/create", adminOnly, clearUnitCache, imageUpload.array("images", 3), createUnit);
router.post("/seed-building", adminOnly, clearUnitCache, seedBuildingUnits);
router.get("/all-unit", adminOnly, cacheGet("units", 25), getAllUnits);
router.get("/status-matrix", adminOnly, cacheGet("units", 20), getUnitStatusMatrix);
router.get("/single-unit/:id", cacheGet("units", 25), getSingleUnit);
router.delete("/del-unit/:id", adminOnly, clearUnitCache, deleteUnit);
router.patch("/update-unit/:id", adminOnly, clearUnitCache, imageUpload.array("images", 3), updateUnit);

module.exports = router;
