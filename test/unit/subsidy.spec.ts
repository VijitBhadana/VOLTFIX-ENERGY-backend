import { calculateSolar, centralSubsidyFor, emi, installedCost } from '../../src/calculator/subsidy';

describe('solar subsidy engine', () => {
  test('central subsidy follows PM Surya Ghar slabs and caps at ₹78,000', () => {
    expect(centralSubsidyFor(1)).toBe(30000);
    expect(centralSubsidyFor(2)).toBe(60000);
    expect(centralSubsidyFor(2.5)).toBe(69000);
    expect(centralSubsidyFor(3)).toBe(78000);
    expect(centralSubsidyFor(10)).toBe(78000);
  });

  test('installed cost never decreases as system size grows (regression: 3.1 kW was cheaper than 3.0 kW)', () => {
    let prev = 0;
    for (let kw = 1; kw <= 100; kw = Math.round((kw + 0.1) * 10) / 10) {
      const c = installedCost(kw);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
    expect(installedCost(3)).toBe(195000);
    expect(installedCost(10)).toBe(195000 + 7 * 60000);
  });

  test('EMI uses reducing balance and matches the standard formula', () => {
    expect(emi(0, 11, 60)).toBe(0);
    // ₹100,000 @ 12% for 12 months ≈ ₹8,885 (well-known figure)
    expect(emi(100000, 12, 12)).toBe(8885);
  });

  test('typical 3 kW Odisha household', () => {
    const r = calculateSolar({ state: 'Odisha', consumerType: 'Residential', monthlyUnits: 360, monthlyBill: 3200, roofArea: 400, shadowPct: 5 });
    expect(r.recommendedKw).toBe(3);
    expect(r.installationCost).toBe(195000);
    expect(r.centralSubsidy).toBe(78000);
    expect(r.stateSubsidy).toBe(0);
    expect(r.netCost).toBe(117000);
    expect(r.twentyFiveYearSavings).toBe(Math.round(r.annualSavings * 22.5));
    expect(r.roi).toBe(Math.round(((r.twentyFiveYearSavings - r.netCost) / r.netCost) * 100));
    expect(r.emiPlans).toHaveLength(3);
  });

  test('state subsidy only for listed states and residential users', () => {
    const g = calculateSolar({ state: 'Gujarat', consumerType: 'Residential', monthlyUnits: 360, monthlyBill: 3000 });
    expect(g.stateSubsidy).toBe(19500);
    const c = calculateSolar({ state: 'Gujarat', consumerType: 'Commercial', monthlyUnits: 3600, monthlyBill: 30000 });
    expect(c.stateSubsidy).toBe(0);
    expect(c.centralSubsidy).toBe(0);
  });

  test('roof area limits system size; residential capped at 10 kW', () => {
    expect(calculateSolar({ monthlyUnits: 1200, monthlyBill: 9000, roofArea: 300 }).recommendedKw).toBe(3);
    expect(calculateSolar({ monthlyUnits: 5000, monthlyBill: 40000, roofArea: 5000 }).recommendedKw).toBe(10);
  });

  test('garbage input never produces NaN/Infinity', () => {
    const inputs = [undefined, {}, { monthlyUnits: 'abc', monthlyBill: null }, { monthlyUnits: 1e12, monthlyBill: -5, roofArea: Infinity, shadowPct: 999 }];
    for (const input of inputs) {
      const r = calculateSolar(input);
      for (const [k, v] of Object.entries(r)) if (typeof v === 'number') expect([k, Number.isFinite(v)]).toEqual([k, true]);
    }
  });

  test('net cost is never negative and zero-cost plans do not divide by zero', () => {
    const r = calculateSolar({ monthlyUnits: 0, monthlyBill: 0 });
    expect(r.netCost).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(r.paybackYears)).toBe(true);
  });
});
