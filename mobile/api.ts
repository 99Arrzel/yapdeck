import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { AlertPreferences, CommandCatalog, Pairing, Session, Space, Thread } from '../shared';

const storeKey = 'yapdeck.device';
export type Snapshot = {
  sessions: Session[]; thread?: Thread; push: boolean; spaces: Space[]; profiles: string[];
  alerts: AlertPreferences; desktopAvailable: boolean; activityAvailable: boolean;
};

export async function saveDevice(pairing: Pairing | null) {
  if (Platform.OS === 'web') {
    if (pairing) sessionStorage.setItem(storeKey, JSON.stringify(pairing));
    else sessionStorage.removeItem(storeKey);
  } else if (pairing) {
    await SecureStore.setItemAsync(storeKey, JSON.stringify(pairing), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  } else await SecureStore.deleteItemAsync(storeKey);
}

export async function loadDevice(): Promise<Pairing | null> {
  if (Platform.OS === 'web' && location.hash) {
    const code = decodeURIComponent(location.hash.slice(1));
    history.replaceState(null, '', location.pathname);
    return pair(code);
  }
  const stored = Platform.OS === 'web' ? sessionStorage.getItem(storeKey) : await SecureStore.getItemAsync(storeKey);
  return stored ? JSON.parse(stored) : null;
}

export async function pair(code: string): Promise<Pairing> {
  let parsed: Pairing;
  try {
    parsed = JSON.parse(code);
    const { origin, token } = parsed;
    const url = new URL(origin);
    const localPreview = Platform.OS === 'web' && origin === 'http://127.0.0.1:8787';
    if ((!localPreview && url.protocol !== 'https:') || url.origin !== origin || !/^[a-f0-9]{64}$/.test(token)) {
      throw new Error();
    }
  } catch {
    throw new Error('Scan the code from bun run pair, not the Expo code.');
  }
  const { token } = await post<{ token: string }>(parsed, '/pair');
  const device = { origin: parsed.origin, token };
  await saveDevice(device);
  return device;
}

export async function request(device: Pairing, path: string, opts: RequestInit, timeout = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(device.origin + path, {
      ...opts, headers: { Authorization: `Bearer ${device.token}`, ...opts.headers }, signal: controller.signal,
    });
    if (!response.ok && response.status !== 304) {
      const message = await response.json().catch(() => null);
      throw new Error(message?.error || `Workstation returned ${response.status}.`);
    }
    return response;
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError) {
      throw new Error('Can’t reach the workstation. Check Tailscale and the bridge.');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

let catalog: { device: Pairing; id: string; expires: number; loading: Promise<CommandCatalog> } | undefined;

export function loadCommands(device: Pairing, id: string): Promise<CommandCatalog> {
  if (catalog?.device === device && catalog.id === id && catalog.expires > Date.now()) return catalog.loading;
  const loading = request(device, `/sessions/${id}/commands`, {}).then(response => response.json() as Promise<CommandCatalog>);
  catalog = { device, id, expires: Date.now() + 30_000, loading };
  void loading.catch(() => { if (catalog?.loading === loading) catalog = undefined; });
  return loading;
}

export async function post<T = { ok: boolean }>(device: Pairing, path: string, body?: object): Promise<T> {
  const response = await request(device, path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }, body && 'images' in body && body.images ? 90_000 : path.endsWith('/command') ? 18_000 : 9000);
  return response.json();
}
