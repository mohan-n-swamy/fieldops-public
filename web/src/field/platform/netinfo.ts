// Browser online/offline detector (replaces @react-native-community/netinfo).
export interface NetInfoState {
  isConnected: boolean;
  isInternetReachable: boolean | null;
}

const current = (): NetInfoState => {
  const on = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  return { isConnected: on, isInternetReachable: on };
};

const NetInfo = {
  async fetch(): Promise<NetInfoState> {
    return current();
  },
  addEventListener(fn: (s: NetInfoState) => void): () => void {
    if (typeof window === 'undefined') return () => {};
    const on = () => fn({ isConnected: true, isInternetReachable: true });
    const off = () => fn({ isConnected: false, isInternetReachable: false });
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  },
};

export default NetInfo;
