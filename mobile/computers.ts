import type { Pairing } from '../shared';

export type Computer = Pairing & { name: string };
export type Library = { computers: Computer[]; active: string | null };
export type AlertLink = { id: string; origin?: string; source?: string };

export async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// A notification may select a saved pairing, never an arbitrary URL.
export async function alertComputer(link: AlertLink, computers: Pairing[], hash: (value: string) => Promise<string>) {
  if (link.origin) return computers.find(c => c.origin === link.origin)?.origin;
  if (link.source) {
    for (const computer of computers) {
      const tag = computer.token.startsWith('web:') ? computer.token.slice(4) : await hash(await hash(computer.token));
      if (tag === link.source) return computer.origin;
    }
    return;
  }
  if (computers.length === 1) return computers[0].origin;
}

export function addComputer(library: Library, pairing: Pairing): Library {
  const { origin, token } = pairing;
  const index = library.computers.findIndex(computer => computer.origin === origin);
  const computers = [...library.computers];
  if (index < 0) computers.push({ origin, token, name: new URL(origin).hostname });
  else computers[index] = { ...computers[index], token };
  return { computers, active: origin };
}

export function renameComputer(library: Library, origin: string, name: string): Library {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a name for this computer.');
  const index = library.computers.findIndex(computer => computer.origin === origin);
  if (index < 0 || library.computers[index].name === trimmed) return library;
  const computers = [...library.computers];
  computers[index] = { ...computers[index], name: trimmed };
  return { ...library, computers };
}

export function removeComputer(library: Library, origin: string): Library {
  const computers = library.computers.filter(computer => computer.origin !== origin);
  if (computers.length === library.computers.length) return library;
  const active = library.active === origin || library.active === null ? computers[0]?.origin ?? null : library.active;
  return { computers, active };
}
