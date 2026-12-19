import { db } from '../data/db';
import type { HealthSyncOutboxItem } from '../domain/types';

export type HealthBridgeMode = 'twa_host' | 'web_standalone';

export function detectHealthBridgeMode(): HealthBridgeMode {
  if (typeof document !== 'undefined' && document.referrer.startsWith('android-app://')) {
    return 'twa_host';
  }
  return 'web_standalone';
}

export function postHealthMessage(type: string, payload: unknown): boolean {
  if (detectHealthBridgeMode() !== 'twa_host') {
    return false;
  }
  try {
    window.parent.postMessage(JSON.stringify({ type, payload }), '*');
    return true;
  } catch {
    return false;
  }
}

export async function flushHealthSyncOutbox(): Promise<{ sent: number; mode: HealthBridgeMode }> {
  const mode = detectHealthBridgeMode();
  const pending: HealthSyncOutboxItem[] = await db.healthSyncOutbox
    .where('status')
    .equals('pending')
    .toArray();

  if (mode !== 'twa_host') {
    return { sent: 0, mode };
  }

  let sent = 0;
  for (const item of pending) {
    const type =
      item.operation === 'upsert' ? 'HEALTH_UPSERT_NUTRITION' : 'HEALTH_DELETE_NUTRITION';
    if (postHealthMessage(type, JSON.parse(item.payloadJson))) {
      sent++;
    }
  }
  return { sent, mode };
}
