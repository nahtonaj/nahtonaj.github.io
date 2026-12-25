export type GlassTheme = 'obsidian' | 'quartz';
export const THEME_STORAGE_KEY = 'scalecal_glass_theme';

const listeners = new Set<(theme: GlassTheme) => void>();

export function sanitizeGlassTheme(raw: unknown): GlassTheme {
  return raw === 'quartz' ? 'quartz' : 'obsidian';
}

export function getStoredGlassTheme(): GlassTheme {
  if (typeof localStorage === 'undefined') return 'obsidian';
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'quartz' ? 'quartz' : 'obsidian';
  } catch {
    return 'obsidian';
  }
}

export function setStoredGlassTheme(theme: GlassTheme): GlassTheme {
  const clean = sanitizeGlassTheme(theme);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, clean);
    } catch {
      // Ignore storage quota errors
    }
  }
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-glass-theme', clean);
  }
  for (const fn of listeners) {
    try {
      fn(clean);
    } catch {
      // Ignore listener errors
    }
  }
  return clean;
}

export function subscribeGlassTheme(listener: (theme: GlassTheme) => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_STORAGE_KEY) {
      listener(getStoredGlassTheme());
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
