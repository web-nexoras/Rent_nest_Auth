const express = require("express");
const router = express.Router();
const { imageUpload } = require("../../helpers/upload");
const { authLimiter } = require("../../middlewares/rateLimit");
const { signup } = require("../../controllers/auth/signUp");
const { verifyOtp } = require("../../controllers/auth/verifyOtp");
const { resendOtp } = require("../../controllers/auth/resendOtp");
const { signin } = require("../../controllers/auth/SignIn");
const { forgotPassword } = require("../../controllers/auth/forgetPass");
const { resetPassword } = require("../../controllers/auth/resetPass");
const { logOut } = require("../../controllers/auth/logOut");
const { refreshToken } = require("../../controllers/auth/refreshToken");
const { getProfile } = require("../../controllers/auth/getProfile");
const { updateProfile } = require("../../controllers/auth/updateProfile");
const {
  googleAuthStart,
  googleAuthCallback,
} = require("../../controllers/auth/googleAuth");
const { authMiddleware } = require("../../middlewares/authMiddleware");
const { checkActive } = require("../../middlewares/checkActive");
const { clearCacheOnSuccess } = require("../../middlewares/redisCache");

const clearAuthCache = clearCacheOnSuccess(
  "admin",
  "tenants",
  "tenant",
  "units",
);

router.post("/signup", authLimiter, clearAuthCache, signup);
router.post("/verify-otp", authLimiter, clearAuthCache, verifyOtp);
router.post("/resend-otp", authLimiter, resendOtp);
router.post("/signin", authLimiter, signin);
router.get("/google", googleAuthStart);
router.get("/google/callback", clearAuthCache, googleAuthCallback);
router.post("/forget-password", authLimiter, forgotPassword);
router.patch("/reset-password/:token", authLimiter, resetPassword);
router.post("/refresh-token", refreshToken);
router.post("/log-out", authMiddleware, logOut);

router.get("/get-profile", authMiddleware, checkActive, getProfile);
router.put(
  "/update-profile",
  authMiddleware,
  checkActive,
  clearAuthCache,
  imageUpload.single("profileImage"),
  updateProfile,
);

module.exports = router;
