import { describe, expect, it } from 'vitest';
import { effectiveRenderTarget } from '@/state/billing';

describe('render target eligibility', () => {
  it('requires an explicit cloud selection and an eligible plan', () => {
    expect(effectiveRenderTarget('cloud', 'creator')).toBe('cloud');
    expect(effectiveRenderTarget('cloud', 'pro')).toBe('cloud');
    expect(effectiveRenderTarget('local', 'pro')).toBe('local');
    expect(effectiveRenderTarget('cloud', 'free')).toBe('local');
    expect(effectiveRenderTarget('cloud', undefined)).toBe('local');
    expect(effectiveRenderTarget(undefined, 'pro')).toBe('local');
  });
});
