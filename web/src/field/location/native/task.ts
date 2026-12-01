// Location-trail task body (used in browser/PWA mode and unit tests; inside android-shell APK, LocationTrailService.kt runs natively).
import * as TaskManager from '@/field/platform/taskManager';
import NetInfo from '@/field/platform/netinfo';
import { runtimePhoneConfig } from '@/field/platform/bridge';
import { makeHttp } from '../../app/http';
import { PATH } from '../../app/api';
import { sessionStore } from '../../app/providers';
import { sendTrail } from '../trailSend';
import { trailStore } from '../trailStore';

export const TRAIL_TASK = 'fieldops.location-trail';

interface Loc { coords: { latitude: number; longitude: number; accuracy: number | null }; timestamp: number; mocked?: boolean }

async function sendDue(): Promise<void> {
  if (!(await NetInfo.fetch()).isConnected) return;
  const cfg = runtimePhoneConfig();
  const baseUrl = cfg.baseUrl, timeoutMs = cfg.timeoutMs;
  const session = sessionStore();
  if (!baseUrl || !(timeoutMs > 0) || session.get() === null || trailStore.serverStop() !== null || trailStore.pendingPunches() > 0) return;
  const http = makeHttp({ baseUrl, timeoutMs, fetch: (...a) => fetch(...a), session, renew: async () => false });
  await sendTrail(trailStore, body => http.post(PATH.location, body), Date.now, false);
}

TaskManager.defineTask(TRAIL_TASK, async ({ data, error }: { data?: unknown; error?: unknown }) => {
  if (error) return;
  const locations = (data as { locations?: Loc[] } | undefined)?.locations ?? [];
  try {
    trailStore.keep(locations.map(l => ({ lat: l.coords.latitude, lng: l.coords.longitude, accuracy: l.coords.accuracy, timestamp: l.timestamp, mocked: l.mocked === true })));
    await sendDue();
  } catch { /* buffered on disk for next run */ }
});
