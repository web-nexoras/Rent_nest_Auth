const { isLongTermRentalEnabled } = require("../helpers/property/propertyService");

const requireLongTermRental = async (req, res, next) => {
  try {
    const enabled = await isLongTermRentalEnabled();
    if (!enabled) {
      return res.status(403).json({
        success: false,
        message: "Long-term rental module is disabled",
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

module.exports = { requireLongTermRental };
