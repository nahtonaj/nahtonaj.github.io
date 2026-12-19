import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AUTO_LOCK_MS,
  DEFAULT_LIFT_GRACE_MS,
  clampAutoLockMs,
  getStoredAutoLockMs,
  setStoredAutoLockMs,
  subscribeAutoLockMs,
} from '../scaleSettings';

describe('scaleSettings', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
  });

  it('defaults to 30 seconds for auto-lock and 45 seconds for lift grace timeout', () => {
    expect(DEFAULT_AUTO_LOCK_MS).toBe(30_000);
    expect(DEFAULT_LIFT_GRACE_MS).toBe(45_000);
    expect(getStoredAutoLockMs()).toBe(30_000);
  });

  it('clamps, persists, and notifies subscribers when auto-lock delay changes', () => {
    expect(clampAutoLockMs(100)).toBe(500);
    expect(clampAutoLockMs(300_000)).toBe(120_000);

    const seen: number[] = [];
    const unsub = subscribeAutoLockMs((ms) => seen.push(ms));
    const saved = setStoredAutoLockMs(15_000);
    expect(saved).toBe(15_000);
    expect(getStoredAutoLockMs()).toBe(15_000);
    expect(seen).toEqual([15_000]);
    unsub();
  });
});
