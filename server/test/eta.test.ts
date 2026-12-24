import { describe, expect, it } from 'vitest';
import {
  computeEtaMinutes,
  computeTravelMinutes,
  isRestaurantOpen,
  normalizeCity,
} from '../src/domain/eta.js';
import { DomainError } from '../src/domain/errors.js';

describe('ETA, city normalization, and open hours', () => {
  it('computes travel and total ETA using haversine formula', () => {
    const samePoint = computeTravelMinutes(12.96801, 77.5871, 12.96801, 77.5871);
    expect(samePoint).toBe(0);
    expect(computeEtaMinutes(15, samePoint)).toBe(15);

    const travel = computeTravelMinutes(12.96801, 77.5871, 12.99, 77.61);
    expect(travel).toBeGreaterThan(0);
    expect(computeEtaMinutes(20, travel)).toBe(20 + travel);
  });

  it('normalizes city names case-insensitively including Bangalore', () => {
    expect(normalizeCity('bangalore')).toBe('Bengaluru');
    expect(normalizeCity('BENGALURU')).toBe('Bengaluru');
    expect(normalizeCity('pune')).toBe('Pune');
    expect(() => normalizeCity('Goa')).toThrowError(DomainError);
  });

  it('handles is_open=false and overnight hours in Asia/Kolkata', () => {
    expect(isRestaurantOpen({ isOpen: false, openHours: '10:00-23:00' }, new Date(), true)).toBe(
      false,
    );

    // 20:00 IST = 14:30 UTC
    const eightPmIst = new Date('2026-12-24T14:30:00Z');
    // 01:00 IST = 19:30 UTC
    const oneAmIst = new Date('2026-12-24T19:30:00Z');
    // 10:00 IST = 04:30 UTC
    const tenAmIst = new Date('2026-12-24T04:30:00Z');

    const overnight = { isOpen: true, openHours: '18:00-02:00' };
    expect(isRestaurantOpen(overnight, eightPmIst, true)).toBe(true);
    expect(isRestaurantOpen(overnight, oneAmIst, true)).toBe(true);
    expect(isRestaurantOpen(overnight, tenAmIst, true)).toBe(false);
  });
});
