// The native side of D-LOC: expo-location background updates in an Android foreground service (iOS: UIBackgroundModes location).
// Docs read 2026-11-13 (SDK 58): https://docs.expo.dev/versions/v58.0.0/sdk/location/ and .../sdk/task-manager/. Needs a development build or a store build:
// "Foreground and background services are not available in Expo Go for Android"; iOS background location is not supported in Expo Go.
// Not run in vitest against a phone. The web build runs the same calls through the shims in src/web.
import * as Location from '@/field/platform/location';
import * as TaskManager from '@/field/platform/taskManager';
import { TRAIL_DISTANCE_M, permState, type PermState } from '../trailRules';
import { trailStore, initTrailStore } from '../trailStore';
import { TRAIL_TASK } from './task';

export type StartResult = 'started' | 'no_permission' | 'unavailable';
export interface OsState { perm: PermState; gps_on: boolean; running: boolean }
export interface TrailTracker {
  start(everyS: number): Promise<StartResult>; stop(): Promise<void>; running(): Promise<boolean>;
  /** What the OS says right now: permission, location switch, task started. */
  os(): Promise<OsState>;
  /** Step 2 of the permission: "Allow all the time". On Android 11+ this opens the system settings page itself. */
  askAlways(): Promise<PermState>;
}

export const tracker: TrailTracker = {
  async start(everyS) {
    try {
      if (!(await TaskManager.isAvailableAsync())) return 'unavailable';
      // Foreground permission is enough to start the foreground service (expo-location: "As a user-initiated foreground service with notification, this does NOT require the background location permission").
      // "Allow all the time" is asked on its own screen (askAlways), with the reason first: on Android 11+ asking opens the settings page.
      if (!(await Location.requestForegroundPermissionsAsync()).granted) return 'no_permission';
      initTrailStore();
      if ((await Location.hasStartedLocationUpdatesAsync(TRAIL_TASK)) && trailStore.every() === everyS) return 'started';
      if (await Location.hasStartedLocationUpdatesAsync(TRAIL_TASK)) await Location.stopLocationUpdatesAsync(TRAIL_TASK);
      trailStore.setEvery(everyS); trailStore.setStartedAt(new Date().toISOString());
      await Location.startLocationUpdatesAsync(TRAIL_TASK, {
        accuracy: Location.Accuracy.High, timeInterval: everyS * 1000, distanceInterval: TRAIL_DISTANCE_M,   // timeInterval is Android only; the task thins on iOS
        deferredUpdatesInterval: 0, deferredUpdatesDistance: 0,                                              // Android batches updates while the app is in the background; 0 delivers each one
        showsBackgroundLocationIndicator: true, pausesUpdatesAutomatically: false,                           // iOS only
        foregroundService: { notificationTitle: 'fieldops is recording your location', notificationBody: 'fieldops is recording your location while you are on shift. It pauses on a break and stops when you check out.', killServiceOnDestroy: false },
      });
      return 'started';
    } catch { return 'unavailable'; }
  },
  async stop() { trailStore.setEvery(0); try {   // 0 first: a fix the OS still delivers after this is dropped by keep(), so it cannot reach the next worker's queue
    if (await Location.hasStartedLocationUpdatesAsync(TRAIL_TASK)) await Location.stopLocationUpdatesAsync(TRAIL_TASK); } catch { /* not started */ } },
  async running() { try { return await Location.hasStartedLocationUpdatesAsync(TRAIL_TASK); } catch { return false; } },
  async os() {
    try {
      if (!(await TaskManager.isAvailableAsync())) return { perm: 'unavailable', gps_on: false, running: false };
      const fg = await Location.getForegroundPermissionsAsync();
      const bg = fg.granted ? await Location.getBackgroundPermissionsAsync() : null;
      return { perm: permState(fg, bg), gps_on: await Location.hasServicesEnabledAsync(), running: await Location.hasStartedLocationUpdatesAsync(TRAIL_TASK) };
    } catch { return { perm: 'unavailable', gps_on: false, running: false }; }
  },
  async askAlways() {
    try {
      const fg = await Location.requestForegroundPermissionsAsync();
      if (fg.granted) await Location.requestBackgroundPermissionsAsync();
    } catch { /* the permission is read again below */ }
    return (await this.os()).perm;
  },
};
