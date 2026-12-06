const authSchema = require("../../models/authSchema");
const { asyncHandler } = require("../../middlewares/asyncHandler");
const {
  uploadCloudinary,
  destroyFromCloudinary,
} = require("../../helpers/cloudinary/cloudinaryUtils");

const updateProfile = asyncHandler(async (req, res) => {
  const { name, presentAddress, permanentAddress, nidNumber, occupation } =
    req.body || {};

  const profileImage = req.file || req.files?.[0];
  const user = await authSchema.findById(req.user._id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  if (typeof name === "string" && name.trim()) user.name = name.trim();
  if (typeof presentAddress === "string" && presentAddress.trim()) {
    user.presentAddress = presentAddress.trim();
  }
  if (typeof permanentAddress === "string" && permanentAddress.trim()) {
    user.permanentAddress = permanentAddress.trim();
  }
  if (typeof nidNumber === "string" && nidNumber.trim()) user.nidNumber = nidNumber.trim();
  if (typeof occupation === "string" && occupation.trim()) {
    user.occupation = occupation.trim();
  }

  // Upload new profile image and remove previous image from Cloudinary
  if (profileImage) {
    const oldProfileImage = user.profileImage;
    const profileImageUrl = await uploadCloudinary({
      mimetype: profileImage.mimetype,
      imgBuffer: profileImage.buffer,
    });

    user.profileImage = profileImageUrl;

    if (oldProfileImage) {
      try {
        await destroyFromCloudinary(oldProfileImage);
      } catch (error) {
        console.error("Old profile image delete error:", error);
      }
    }
  }

  await user.save();

  return res.status(200).json({
    success: true,
    message: "Profile updated successfully",
    user,
  });
});

module.exports = {
  updateProfile,
};
