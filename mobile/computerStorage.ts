import type { Library } from './computers';

const key = 'yapdeck.computers';

export async function loadLibrary(): Promise<Library> {
  const saved = localStorage.getItem(key);
  return saved ? JSON.parse(saved) : { computers: [], active: null };
}

export async function saveLibrary(library: Library) {
  if (library.computers.length) localStorage.setItem(key, JSON.stringify(library));
  else localStorage.removeItem(key);
}
