const propertySchema = require("../../models/propertySchema");
const { ensureDefaultProperty } = require("../units/seedService");

const getOrInitProperty = async () => {
  let property = await propertySchema.findOne({}).sort({ createdAt: 1 });
  if (!property) {
    property = await ensureDefaultProperty();
  }
  return property;
};

module.exports = { getOrInitProperty };
