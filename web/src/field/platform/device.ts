// Device metadata: reads real Android hardware info from FieldOpsAndroid when inside the APK, else browser UA.
import { androidBridge, type NativeDeviceInfo } from './bridge';

function readNative(): NativeDeviceInfo | null {
  const br = androidBridge();
  if (!br) return null;
  try { return JSON.parse(br.getDeviceInfo()) as NativeDeviceInfo; } catch { return null; }
}

const nativeInfo = readNative();
const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
const isAndroidUa = /Android/i.test(ua);

export const osName: string = nativeInfo?.osName ?? (isAndroidUa ? 'Android' : 'Web');
export const osVersion: string | null = nativeInfo?.osVersion ?? null;
export const modelName: string | null = nativeInfo?.modelName ?? (nativeInfo ? 'Android phone' : 'Web browser');
export const isDevice: boolean = nativeInfo ? nativeInfo.isDevice : true;
export const isRootedExperimentalAsync = async (): Promise<boolean> => nativeInfo?.rooted === true;
