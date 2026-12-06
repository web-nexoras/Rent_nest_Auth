const authSchema = require("../../models/authSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  hashToken,
  generateAccessToken,
  generateRefreshToken,
} = require("../../helpers/auth/authUtils");
const {
  accessCookieConfig,
  refreshCookieConfig,
} = require("../../helpers/auth/cookies");

const verifyOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;

  if (!email || !otp) {
    return res.status(400).json({
      success: false,
      message: "Email and OTP are required",
    });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanOtp = String(otp).trim();

  // Verify hashed OTP and check expiry
  const user = await authSchema.findOne({
    email: cleanEmail,
    otp: hashToken(cleanOtp),
    otpExpiry: { $gt: new Date() },
    isVerified: false,
  });

  if (!user) {
    return res.status(400).json({
      success: false,
      message: "Invalid or expired OTP",
    });
  }

  user.isVerified = true;
  if (user.approvalStatus !== "rejected") {
    user.approvalStatus = "approved";
  }
  user.otp = null;
  user.otpExpiry = null;

  await user.save();

  // Sign the verified user in immediately so booking checkout can continue without extra login
  if (user.isActive) {
    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);
    res
      .cookie("accTkn", accessToken, accessCookieConfig)
      .cookie("refTkn", refreshToken, refreshCookieConfig);
  }

  return res.status(200).json({
    success: true,
    message: "Email verified successfully!",
    user: {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      approvalStatus: user.approvalStatus,
      isVerified: user.isVerified,
    },
  });
});

module.exports = {
  verifyOtp,
};
