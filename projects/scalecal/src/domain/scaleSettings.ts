export const AUTO_LOCK_STORAGE_KEY = 'scalecal_auto_lock_ms';
export const DEFAULT_AUTO_LOCK_MS = 30_000;
export const DEFAULT_LIFT_GRACE_MS = 45_000;
export const MIN_AUTO_LOCK_MS = 500;
export const MAX_AUTO_LOCK_MS = 120_000;

const listeners = new Set<(ms: number) => void>();

export function clampAutoLockMs(ms: number): number {
  if (!Number.isFinite(ms)) return DEFAULT_AUTO_LOCK_MS;
  return Math.max(MIN_AUTO_LOCK_MS, Math.min(MAX_AUTO_LOCK_MS, Math.round(ms)));
}

export function getStoredAutoLockMs(): number {
  if (typeof localStorage === 'undefined') return DEFAULT_AUTO_LOCK_MS;
  try {
    const raw = localStorage.getItem(AUTO_LOCK_STORAGE_KEY);
    if (!raw) return DEFAULT_AUTO_LOCK_MS;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_AUTO_LOCK_MS;
    return clampAutoLockMs(parsed);
  } catch {
    return DEFAULT_AUTO_LOCK_MS;
  }
}

export function setStoredAutoLockMs(ms: number): number {
  const clamped = clampAutoLockMs(ms);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AUTO_LOCK_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage quota errors
    }
  }
  for (const fn of listeners) {
    try {
      fn(clamped);
    } catch {
      // Ignore listener errors
    }
  }
  return clamped;
}

export function subscribeAutoLockMs(listener: (ms: number) => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === AUTO_LOCK_STORAGE_KEY) {
      listener(getStoredAutoLockMs());
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}
