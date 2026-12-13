import { describe, expect, it } from 'vitest';
import { extractProviderFeeCents } from '../../src/modules/finance/provider-fees.js';

describe('extractProviderFeeCents', () => {
  it('converts known provider fee details to integer cents', () => {
    expect(extractProviderFeeCents({ fee_details: [{ amount: 1.23 }, { amount: 0.57 }] })).toBe(180);
  });

  it('keeps unavailable or malformed fees unknown', () => {
    expect(extractProviderFeeCents({})).toBeNull();
    expect(extractProviderFeeCents({ fee_details: [{ amount: 'unknown' }] })).toBeNull();
  });
});
