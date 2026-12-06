const express = require("express");
const router = express.Router();

const { getAdminGuests } = require("../../controllers/guests/getAdminGuests");
const { getGuestHistory } = require("../../controllers/guests/getGuestHistory");
const { updateGuestNote } = require("../../controllers/guests/updateGuestNote");
const { anonymizeGuest } = require("../../controllers/guests/anonymizeGuest");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { adminOnly } = require("../../middlewares/adminOnly");

const requireAdmin = [authMiddleware, checkActive, adminOnly];

// Spec paths (/guests) and frontend convention aliases (/admin/guests)
router.get("/guests", ...requireAdmin, getAdminGuests);
router.get("/guests/:key/history", ...requireAdmin, getGuestHistory);
router.put("/guests/:key/note", ...requireAdmin, updateGuestNote);
router.post("/guests/:key/anonymize", ...requireAdmin, anonymizeGuest);

router.get("/admin/guests", ...requireAdmin, getAdminGuests);
router.get("/admin/guests/:key/history", ...requireAdmin, getGuestHistory);
router.put("/admin/guests/:key/note", ...requireAdmin, updateGuestNote);
router.post("/admin/guests/:key/anonymize", ...requireAdmin, anonymizeGuest);

module.exports = router;
