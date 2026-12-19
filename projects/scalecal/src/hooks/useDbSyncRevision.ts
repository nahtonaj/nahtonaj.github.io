import { useEffect, useState } from 'react';
import { subscribeDbChanges } from '../data/db';

/**
 * Increments whenever a local DB mutation occurs in this window, another open tab /
 * installed PWA window, or on focus/visibility resume so Dexie useLiveQuery hooks stay fresh.
 */
export function useDbSyncRevision(): number {
  const [rev, setRev] = useState(0);

  useEffect(() => {
    return subscribeDbChanges(() => {
      setRev((r) => r + 1);
    });
  }, []);

  return rev;
}
