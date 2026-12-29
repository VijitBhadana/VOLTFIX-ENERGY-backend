// India PM Surya Ghar Yojana: solar sizing and subsidy engine.
// Pure functions, no I/O, so the API and the tests run exactly the same maths.
// All figures are ESTIMATES for planning, not a quotation; keep the UI disclaimer.

export interface SolarInput {
  state?: string;
  consumerType?: string;
  monthlyUnits?: unknown;
  monthlyBill?: unknown;
  roofArea?: unknown;
  shadowPct?: unknown;
  tariff?: unknown;
}

const finite = (v: unknown, min = 0, max = Infinity): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Installed cost in ₹. Marginal pricing by band so a bigger system can never cost less than a smaller one. */
export function installedCost(kw: number): number {
  const a = Math.min(kw, 3); // first 3 kW @ ₹65,000/kW
  const b = Math.min(Math.max(kw - 3, 0), 7); // next 7 kW  @ ₹60,000/kW
  const c = Math.max(kw - 10, 0); // beyond 10  @ ₹55,000/kW
  return Math.round(a * 65000 + b * 60000 + c * 55000);
}

/** Central subsidy slabs: ₹30k/kW up to 2 kW, +₹18k for the 3rd kW, capped at ₹78,000. Residential only. */
export function centralSubsidyFor(kw: number): number {
  if (kw >= 3) return 78000;
  if (kw >= 2) return Math.min(78000, 60000 + Math.round((kw - 2) * 18000));
  return Math.round(kw * 30000);
}

/** Reducing-balance EMI (standard formula). */
export function emi(principal: number, annualRatePct: number, months: number): number {
  if (!(principal > 0) || !(months > 0)) return 0;
  const r = annualRatePct / 1200;
  if (r === 0) return Math.round(principal / months);
  const f = Math.pow(1 + r, months);
  return Math.round((principal * r * f) / (f - 1));
}

const STATE_SUBSIDY_STATES = ['Gujarat', 'Maharashtra', 'Rajasthan', 'Karnataka', 'Tamil Nadu', 'Uttar Pradesh'];
const EMI_PLANS: Array<[number, number]> = [
  [36, 10.5],
  [60, 11],
  [84, 11.5],
];

export function calculateSolar(input?: SolarInput | null) {
  const src: SolarInput = input || {};
  const monthlyUnits = finite(src.monthlyUnits, 0, 1e7);
  const monthlyBill = finite(src.monthlyBill, 0, 1e9);
  const roofArea = finite(src.roofArea, 0, 1e7);
  const shadowPct = finite(src.shadowPct, 0, 50);
  const consumerType = ['Residential', 'Commercial', 'Industrial'].includes(src.consumerType ?? '') ? src.consumerType : 'Residential';
  const residential = consumerType === 'Residential';

  const derivedTariff = monthlyUnits > 0 && monthlyBill > 0 ? monthlyBill / monthlyUnits : finite(src.tariff) || 8;
  const perUnitTariff = Math.max(4, Math.min(15, derivedTariff));

  let kw = Math.max(1, monthlyUnits / 120);
  if (roofArea > 0) {
    const maxByRoof = roofArea / 100;
    if (maxByRoof >= 1 && kw > maxByRoof) kw = maxByRoof;
  }
  kw = round1(Math.max(1, Math.min(residential ? 10 : 100, kw)));

  const panelWattage = 550;
  const panels = Math.ceil((kw * 1000) / panelWattage);
  const roofUsed = Math.round(kw * 100);
  const roofUtilization = roofArea > 0 ? Math.min(100, Math.round((roofUsed / roofArea) * 100)) : null;

  const inverter = `${kw} kW ${residential ? 'String Inverter (MPPT)' : 'Three-Phase String Inverter'}`;
  const battery = residential ? 'Optional 5 kWh Li-ion (backup)' : 'Not required (Grid-tied Net Metering)';

  const installationCost = installedCost(kw);
  const centralSubsidy = residential ? centralSubsidyFor(kw) : 0;
  const stateSubsidy =
    residential && STATE_SUBSIDY_STATES.includes(src.state ?? '') ? Math.min(20000, Math.round(installationCost * 0.1)) : 0;
  const netCost = Math.max(0, installationCost - centralSubsidy - stateSubsidy);

  const annualGen = Math.round(kw * 4.2 * (1 - shadowPct / 100) * 365);
  const monthlyGen = Math.round(annualGen / 12);
  const effectiveOffset = monthlyUnits > 0 ? Math.min(monthlyGen, monthlyUnits) : monthlyGen;
  const monthlySavings = Math.round(effectiveOffset * perUnitTariff);
  const annualSavings = monthlySavings * 12;
  // 25 years of output with ~0.5%/yr panel degradation ≈ 22.5 "full years".
  const twentyFiveYearSavings = Math.round(annualSavings * 22.5);

  const paybackYears = annualSavings > 0 ? round1(netCost / annualSavings) : 0;
  const roi = netCost > 0 ? Math.round(((twentyFiveYearSavings - netCost) / netCost) * 100) : 0;

  const co2Reduced = Math.round(annualGen * 0.82);
  const treesSaved = Math.round(co2Reduced / 21);

  return {
    recommendedKw: kw,
    panels,
    panelWattage,
    roofUsed,
    roofUtilization,
    inverter,
    battery,
    installationCost,
    centralSubsidy,
    stateSubsidy,
    netCost,
    netMeterEligible: true,
    perUnitTariff: Math.round(perUnitTariff * 100) / 100,
    monthlyGen,
    annualGen,
    monthlySavings,
    annualSavings,
    twentyFiveYearSavings,
    paybackYears,
    roi,
    co2Reduced,
    treesSaved,
    emiPlans: EMI_PLANS.map(([m, rate]) => ({ tenure: `${m} months`, rate: `${rate}%`, emi: emi(netCost, rate, m) })),
  };
}

export type SolarPlan = ReturnType<typeof calculateSolar>;
