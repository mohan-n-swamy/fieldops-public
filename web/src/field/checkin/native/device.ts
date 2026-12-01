// Real adapters for Ports.geo, Ports.files, Ports.face.captureSelfie. Not run in vitest: they need a phone.
import * as Location from '@/field/platform/location';
import * as ImagePicker from '@/field/platform/media';
import * as Crypto from '@/field/platform/crypto';
import { File } from '@/field/platform/media';
import { uuidv7 } from '@/field/platform/crypto';
import type { GeoFix, Ports, SelfieResult } from '../types';

/** Ports.newEventId: a UUIDv7, so event ids sort by time (rule 11 item 1: recordPunch's newEventId). */
export const newEventId: Ports['newEventId'] = () => uuidv7();

export const geo: Ports['geo'] = {
  // null on denied permission or any failure. The punch is still stored, the server adds reason 4 (geo_missing).
  async getFix(): Promise<GeoFix | null> {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (!perm.granted) return null;
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      return {
        lat_deg: pos.coords.latitude, lng_deg: pos.coords.longitude, accuracy_m: pos.coords.accuracy ?? NaN,
        fixed_at: new Date(pos.timestamp).toISOString(), mock: pos.mocked === true,
      };
    } catch { return null; }
  },
};

function hex(buf: ArrayBuffer): string { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }

export const files: Ports['files'] = {
  async read(path) { try { const f = new File(path); return f.exists ? new Uint8Array(await f.arrayBuffer()) : null; } catch { return null; } },
  async sha256(path) {
    try { const f = new File(path); return f.exists ? hex(await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await f.arrayBuffer())) : null; }
    catch { return null; }
  },
  async remove(path) { try { new File(path).delete(); } catch { /* already gone */ } },
};

// Front camera through the system camera. Liveness is the server's job (D2), so this only takes the picture. quality 0.5: full-quality photos were 2 to 5 MB and the upload was cut off on mobile data (first trial, 2026-11-13).
export async function captureSelfie(): Promise<SelfieResult> {
  try {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return { ok: false, reason: 'no_camera' };
    const r = await ImagePicker.launchCameraAsync({ cameraType: ImagePicker.CameraType.front, mediaTypes: ['images'], quality: 0.5 });
    if (r.canceled || r.assets.length === 0) return { ok: false, reason: 'cancelled' };
    const path = r.assets[0]!.uri; // length checked above; ! for noUncheckedIndexedAccess (rule 12 item 29)
    const sha256 = await files.sha256(path);
    return sha256 === null ? { ok: false, reason: 'capture_failed' } : { ok: true, media_id: uuidv7(), path, sha256 };
  } catch { return { ok: false, reason: 'capture_failed' }; }
}
