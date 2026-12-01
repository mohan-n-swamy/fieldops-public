// Camera capture + offline-durable media blob storage (IndexedDB + memory cache).
// Replaces both expo-image-picker and expo-file-system.
import { idbDeleteBlob, idbGetBlob, idbPutBlob } from './sqlite';

const bytes = new Map<string, Uint8Array>();

export const CameraType = { front: 'front', back: 'back' } as const;

export const requestCameraPermissionsAsync = async (): Promise<{ granted: boolean }> =>
  ({ granted: typeof navigator !== 'undefined' && !!(navigator.mediaDevices || typeof document !== 'undefined') });

async function fromCamera(facingMode: 'user' | 'environment' = 'user'): Promise<Blob | null> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode } });
  try {
    const v = document.createElement('video');
    v.srcObject = stream;
    v.muted = true;
    v.playsInline = true;
    await v.play();
    await new Promise(r => setTimeout(r, 300));
    const c = document.createElement('canvas');
    c.width = v.videoWidth || 640;
    c.height = v.videoHeight || 480;
    c.getContext('2d')!.drawImage(v, 0, 0);
    return await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.78));
  } finally {
    stream.getTracks().forEach(t => t.stop());
  }
}

const fromFile = (facingMode: 'user' | 'environment' = 'user') => new Promise<Blob | null>(res => {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = 'image/*';
  i.setAttribute('capture', facingMode);
  i.onchange = () => res(i.files?.[0] ?? null);
  i.oncancel = () => res(null);
  i.click();
});

export async function launchCameraAsync(opts?: { cameraType?: string; quality?: number; mediaTypes?: unknown }): Promise<{ canceled: boolean; assets: Array<{ uri: string }> }> {
  const facing = opts?.cameraType === CameraType.back ? 'environment' : 'user';
  let blob: Blob | null = null;
  try { blob = await fromCamera(facing); } catch { blob = await fromFile(facing); }
  if (!blob) return { canceled: true, assets: [] };
  const uri = `fieldops://media/${globalThis.crypto.randomUUID()}.jpg`;
  const data = new Uint8Array(await blob.arrayBuffer());
  bytes.set(uri, data);
  await idbPutBlob(uri, data);
  return { canceled: false, assets: [{ uri }] };
}

export async function hydrateMediaUri(uri: string): Promise<boolean> {
  if (bytes.has(uri)) return true;
  const fromDisk = await idbGetBlob(uri);
  if (!fromDisk) return false;
  bytes.set(uri, fromDisk);
  return true;
}

export class File {
  constructor(private uri: string) {}
  get exists(): boolean { return bytes.has(this.uri); }
  async arrayBuffer(): Promise<ArrayBuffer> {
    let b = bytes.get(this.uri);
    if (!b) {
      b = (await idbGetBlob(this.uri)) ?? undefined;
      if (b) bytes.set(this.uri, b);
    }
    if (!b) throw new Error('media file missing');
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  }
  delete(): void {
    bytes.delete(this.uri);
    void idbDeleteBlob(this.uri);
  }
}
