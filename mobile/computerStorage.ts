import { Platform } from 'react-native';
import { getItemAsync as get, setItemAsync, deleteItemAsync as drop, WHEN_UNLOCKED_THIS_DEVICE_ONLY } from 'expo-secure-store';
import { addComputer, type Library } from './computers';

const legacyKey = 'yapdeck.device';
const libraryKey = 'yapdeck.computers';

type Slot = 'a' | 'b';
const other = (slot: Slot): Slot => slot === 'a' ? 'b' : 'a';
const slotKey = (slot: Slot, part: string | number) => `${libraryKey}.${slot}.${part}`;

type LibraryStorage = {
  read(): string | null | Promise<string | null>;
  readLegacy(): string | null | Promise<string | null>;
  write(value: string): void | Promise<void>;
  clearLegacy(): void | Promise<void>;
};

function storage(): LibraryStorage {
  if (Platform.OS === 'web') {
    return {
      read: () => sessionStorage.getItem(libraryKey),
      readLegacy: () => sessionStorage.getItem(legacyKey),
      write: (value: string) => sessionStorage.setItem(libraryKey, value),
      clearLegacy: () => sessionStorage.removeItem(legacyKey),
    };
  }

  const set = (key: string, value: string) => setItemAsync(key, value, { keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  const current = async () => await get(libraryKey) as Slot | null;
  const count = async (slot: Slot) => Number(await get(slotKey(slot, 'count')));
  async function clear(slot: Slot) {
    const size = await count(slot);
    if (!size) return;
    for (let i = 0; i < size; i++) await drop(slotKey(slot, i));
    await drop(slotKey(slot, 'count'));
  }

  return {
    async read() {
      const slot = await current();
      if (!slot) return null;
      const size = await count(slot);
      if (!size) throw new Error('Could not read saved computers.');
      const parts: string[] = [];
      for (let i = 0; i < size; i++) {
        const part = await get(slotKey(slot, i));
        if (part === null) throw new Error('Could not read saved computers.');
        parts.push(part);
      }
      // Retire any leftover snapshot from an interrupted write or cleanup.
      await clear(other(slot)).catch(() => {});
      return parts.join('');
    },
    readLegacy: () => get(legacyKey),
    async write(value: string) {
      const previous = await current();
      const slot = previous ? other(previous) : 'a';
      // Match whole Unicode code points, at most 1920 UTF-8 bytes per SecureStore value.
      const parts = value.match(/.{1,480}/gsu)!;
      await clear(slot);
      await set(slotKey(slot, 'count'), String(parts.length));
      for (let i = 0; i < parts.length; i++) await set(slotKey(slot, i), parts[i]);
      // Publish only after every part is saved. Cleanup can't undo a committed update.
      await set(libraryKey, slot);
      if (previous) await clear(previous).catch(() => {});
    },
    clearLegacy: () => drop(legacyKey),
  };
}

const store = storage();
let pending = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

async function clearLegacy(store: LibraryStorage) {
  try { await store.clearLegacy(); } catch { /* Retry the cleanup the next time the library is opened. */ }
}

export async function loadLibrary(): Promise<Library> {
  return serial(async () => {
    const saved = await store.read();
    if (saved !== null) {
      const library: Library = JSON.parse(saved);
      await clearLegacy(store);
      return library;
    }
    const empty: Library = { computers: [], active: null };
    const legacy = await store.readLegacy();
    if (legacy === null) return empty;
    const library = addComputer(empty, JSON.parse(legacy));
    await store.write(JSON.stringify(library));
    await clearLegacy(store);
    return library;
  });
}

export async function saveLibrary(library: Library): Promise<void> {
  return serial(async () => {
    await store.write(JSON.stringify(library));
    await clearLegacy(store);
  });
}
