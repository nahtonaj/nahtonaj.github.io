let activeRegistration: ServiceWorkerRegistration | null = null;
let initialized = false;
let lastCheckAt = 0;

const MIN_CHECK_INTERVAL_MS = 10_000;
const PERIODIC_CHECK_MS = 60_000;

function getPwaBaseUrl(): string {
  const raw = import.meta.env.BASE_URL || '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

export function getAppBuildTime(): string {
  return typeof __APP_BUILD_TIME__ !== 'undefined' ? __APP_BUILD_TIME__ : 'dev';
}

async function triggerUpdateCheck(force = false): Promise<void> {
  if (!activeRegistration) return;
  const now = Date.now();
  if (!force && now - lastCheckAt < MIN_CHECK_INTERVAL_MS) return;
  lastCheckAt = now;
  try {
    await activeRegistration.update();
  } catch {
    // Ignore transient offline / network errors during background checks
  }
}

export function registerPwaAutoUpdate(): void {
  if (
    initialized ||
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !import.meta.env.PROD ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }
  initialized = true;

  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  const register = async () => {
    const baseUrl = getPwaBaseUrl();
    try {
      const reg = await navigator.serviceWorker.register(`${baseUrl}sw.js`, {
        scope: baseUrl,
        updateViaCache: 'none',
      });
      activeRegistration = reg;
      void triggerUpdateCheck(true);
    } catch {
      // Service worker registration failed (e.g. non-secure context)
    }
  };

  if (document.readyState === 'complete') {
    void register();
  } else {
    window.addEventListener('load', () => {
      void register();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void triggerUpdateCheck(false);
    }
  });
  window.addEventListener('focus', () => {
    void triggerUpdateCheck(false);
  });
  window.addEventListener('online', () => {
    void triggerUpdateCheck(true);
  });

  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void triggerUpdateCheck(false);
    }
  }, PERIODIC_CHECK_MS);
}

export async function checkForAppUpdate(): Promise<'updated' | 'up-to-date' | 'unsupported'> {
  if (
    typeof navigator === 'undefined' ||
    !import.meta.env.PROD ||
    !('serviceWorker' in navigator)
  ) {
    return 'unsupported';
  }

  try {
    const baseUrl = getPwaBaseUrl();
    const reg =
      activeRegistration ??
      (await navigator.serviceWorker.getRegistration(baseUrl)) ??
      (await navigator.serviceWorker.register(`${baseUrl}sw.js`, {
        scope: baseUrl,
        updateViaCache: 'none',
      }));
    activeRegistration = reg;
    lastCheckAt = Date.now();
    await reg.update();

    if (reg.waiting || reg.installing) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return 'updated';
    }
    return 'up-to-date';
  } catch {
    return 'up-to-date';
  }
}
