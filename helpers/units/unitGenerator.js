const { deriveSafeMonthlyRate } = require("../booking/pricing");

// 48-unit building blueprint across Floors A-L (4 apartment tiers per floor)
const FLOORS = [
  { letter: "A", level: 1 },
  { letter: "B", level: 2 },
  { letter: "C", level: 3 },
  { letter: "D", level: 4 },
  { letter: "E", level: 5 },
  { letter: "F", level: 6 },
  { letter: "G", level: 7 },
  { letter: "H", level: 8 },
  { letter: "I", level: 9 },
  { letter: "J", level: 10 },
  { letter: "K", level: 11 },
  { letter: "L", level: 12 },
];

const DEFAULT_PROPERTY_DATA = {
  name: "Rent Nest Dhaka",
  slug: "rent-nest-dhaka",
  currency: "BDT",
  timezone: "Asia/Dhaka",
  checkInTime: "14:00",
  checkOutTime: "11:00",
  taxPercent: 5,
  serviceChargePercent: 5,
  cleaningFee: 500,
  approvalMode: "instant",
  pendingHoldHours: 24,
  approvedHoldHours: 12,
  paymentHoldMinutes: 30,
  minNights: 1,
  maxNights: 90,
  weeklyThresholdNights: 7,
  fortnightThresholdNights: 15,
  monthlyThresholdNights: 30,
  modules: {
    longTermRental: true,
  },
  cancellationPolicy:
    "Free cancellation before payment confirmation. Confirmed bookings cancelled later are subject to property review for refund.",
  contact: {
    email: "webnexoras.bd@gmail.com",
    phone: "01894277518",
    whatsapp: "01894277518",
    address: "Plot 12, Road 7, Banani, Dhaka 1213",
    city: "Dhaka",
    country: "Bangladesh",
  },
};

const UNIT_TIERS = [
  {
    slot: 1,
    slug: "corner-family-suite",
    type: "Corner Family Suite",
    tier: "luxury",
    sizeSqft: 1650,
    bedrooms: 3,
    bathrooms: 3,
    maxGuests: 6,
    bedType: "2 King + 1 Queen",
    baseRent: 28000,
    nightlyRate: 2500,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 2500, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      DEFAULT_PROPERTY_DATA,
    ),
    minNights: null,
    view: "South Panoramic View",
    amenities: [
      "High-Speed Wi-Fi",
      "Air Conditioning",
      "Full Modular Kitchen",
      "South-Facing Balcony",
      "Dedicated Covered Parking",
      "24/7 Backup Generator",
      "Smart TV",
    ],
    description:
      "Corner Family Suite · 3 Bedrooms, 3 Baths, South-facing panoramic balcony, dedicated covered parking.",
  },
  {
    slot: 2,
    slug: "standard-family-residence",
    type: "Standard Family Residence",
    tier: "comfort",
    sizeSqft: 1350,
    bedrooms: 3,
    bathrooms: 2,
    maxGuests: 5,
    bedType: "1 King + 2 Queen",
    baseRent: 22000,
    nightlyRate: 2000,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 2000, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      DEFAULT_PROPERTY_DATA,
    ),
    minNights: null,
    view: "Garden & City View",
    amenities: [
      "High-Speed Wi-Fi",
      "Air Conditioning",
      "Equipped Kitchen",
      "Dual Balconies",
      "24/7 Security & CCTV",
      "Elevator Access",
    ],
    description:
      "Standard Family Residence · 3 Bedrooms, 2 Baths, open dining/living layout, dual balconies.",
  },
  {
    slot: 3,
    slug: "executive-couple-suite",
    type: "Executive Couple Suite",
    tier: "comfort",
    sizeSqft: 1050,
    bedrooms: 2,
    bathrooms: 2,
    maxGuests: 4,
    bedType: "1 King + 1 Double",
    baseRent: 16500,
    nightlyRate: 1500,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 1500, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      DEFAULT_PROPERTY_DATA,
    ),
    minNights: null,
    view: "Courtyard View",
    amenities: [
      "High-Speed Fiber Wi-Fi",
      "Air Conditioning",
      "Modular Kitchen",
      "Dedicated Workspace",
      "24/7 Security & CCTV",
    ],
    description:
      "Executive Couple Suite · 2 Bedrooms, 2 Baths, modern modular kitchen, high-speed fiber ready.",
  },
  {
    slot: 4,
    slug: "compact-urban-studio",
    type: "Compact Urban Studio",
    tier: "economy",
    sizeSqft: 800,
    bedrooms: 2,
    bathrooms: 1,
    maxGuests: 3,
    bedType: "1 Queen + 1 Single",
    baseRent: 12500,
    nightlyRate: 1200,
    weeklyDiscountPercent: 7,
    fortnightDiscountPercent: 10,
    monthlyRate: deriveSafeMonthlyRate(
      { nightlyRate: 1200, weeklyDiscountPercent: 7, fortnightDiscountPercent: 10 },
      DEFAULT_PROPERTY_DATA,
    ),
    minNights: null,
    view: "City View",
    amenities: [
      "High-Speed Wi-Fi",
      "Air Conditioning",
      "Kitchenette",
      "24/7 Security & CCTV",
      "Backup Power",
    ],
    description:
      "Compact Urban Studio · 2 Bedrooms, 1 Bath, efficient layout ideal for professionals or small families.",
  },
];

const getMonthlyFloorPremium = (level) => (level >= 9 ? 1000 : level >= 5 ? 500 : 0);

const getNightlyFloorPremium = (level) => (level >= 9 ? 200 : level >= 5 ? 100 : 0);

const getFloorLetterAndLevel = (unitNumber = "") => {
  const match = String(unitNumber).trim().toUpperCase().match(/^([A-L])-(\d{1,2})\d{2}$/);
  if (!match) return null;
  const letter = match[1];
  const floor = FLOORS.find((item) => item.letter === letter);
  return floor || null;
};

const getTierBySlotOrUnitNumber = (unitNumber = "") => {
  const match = String(unitNumber).trim().toUpperCase().match(/^[A-L]-\d{1,2}(\d{2})$/);
  if (!match) return null;
  const slot = Number(match[1]);
  return UNIT_TIERS.find((tier) => tier.slot === slot) || null;
};

function generateStandardBuildingUnits({ propertyId = null, categoryMap = {} } = {}) {
  const units = [];

  for (const { letter, level } of FLOORS) {
    const monthlyPremium = getMonthlyFloorPremium(level);
    const nightlyPremium = getNightlyFloorPremium(level);

    for (const tier of UNIT_TIERS) {
      const unitNumber = `${letter}-${level}${String(tier.slot).padStart(2, "0")}`;
      const categoryId = categoryMap[tier.slug] || categoryMap[tier.type] || null;
      units.push({
        unitNumber,
        property: propertyId,
        category: categoryId,
        floor: `${letter} (Floor ${level})`,
        floorLevel: level,
        view: level >= 9 ? `High-Floor ${tier.view}` : tier.view,
        isBookable: true,
        nightlyPremium,
        sizeSqft: tier.sizeSqft,
        bedrooms: tier.bedrooms,
        rentAmount: tier.baseRent + monthlyPremium,
        rentDueDay: 5,
        status: "vacant",
        description: tier.description,
        images: [],
      });
    }
  }

  return units;
}

module.exports = {
  FLOORS,
  DEFAULT_PROPERTY_DATA,
  UNIT_TIERS,
  getMonthlyFloorPremium,
  getNightlyFloorPremium,
  getFloorLetterAndLevel,
  getTierBySlotOrUnitNumber,
  generateStandardBuildingUnits,
};
