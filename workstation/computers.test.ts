import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { addComputer, alertComputer, removeComputer, renameComputer, type Library } from '../mobile/computers';

const empty: Library = { computers: [], active: null };
const pc = { origin: 'https://workstation.example.test', token: 'a'.repeat(64) };
const laptop = { origin: 'https://workstation.example.test:8443', token: 'b'.repeat(64) };

test('pairing a distinct origin keeps both credentials and names fall back to the hostname', () => {
  const library = addComputer(addComputer(empty, pc), laptop);
  expect(library).toEqual({
    computers: [
      { ...pc, name: 'workstation.example.test' },
      { ...laptop, name: 'workstation.example.test' },
    ],
    active: laptop.origin,
  });
});

test('scanning the same computer rotates only its token and preserves the chosen name', () => {
  const named = renameComputer(addComputer(empty, pc), pc.origin, '  Home PC  ');
  const library = addComputer(named, laptop);
  const renewed = { ...pc, token: 'c'.repeat(64) };
  expect(addComputer(library, renewed)).toEqual({
    computers: [{ ...renewed, name: 'Home PC' }, { ...laptop, name: 'workstation.example.test' }],
    active: pc.origin,
  });
  expect(library.computers[0]).toEqual({ ...pc, name: 'Home PC' });
  expect(() => renameComputer(library, pc.origin, ' \n\t ')).toThrow('Enter a name for this computer.');
});

test('removal preserves a different active computer, or chooses a surviving one', () => {
  const library = addComputer(addComputer(empty, pc), laptop);
  const onlyLaptop = removeComputer(library, pc.origin);
  expect(onlyLaptop.active).toBe(laptop.origin);
  expect(onlyLaptop.computers.map(computer => computer.origin)).toEqual([laptop.origin]);
  const onlyPc = removeComputer(library, laptop.origin);
  expect(onlyPc.active).toBe(pc.origin);
  expect(onlyPc.computers.map(computer => computer.origin)).toEqual([pc.origin]);
  expect(removeComputer(onlyPc, pc.origin)).toEqual(empty);
});

test('a session alert targets its own computer, never the active one by default', async () => {
  const id = 'f869e617-4895-42b0-9168-40017294d0ec';
  const both = [pc, laptop];
  const hash = async (value: string) => createHash('sha256').update(value).digest('hex');
  const source = await hash(await hash(laptop.token));
  expect(await alertComputer({ id, source }, both, hash)).toBe(laptop.origin);
  const browser = { ...laptop, token: `web:${source}` };
  expect(await alertComputer({ id, source }, [pc, browser], hash)).toBe(laptop.origin);
  expect(await alertComputer({ id, source }, [{ ...browser, token: `web:${'0'.repeat(64)}` }], hash)).toBeUndefined();
  expect(await alertComputer({ id, origin: pc.origin }, both, hash)).toBe(pc.origin);
  expect(await alertComputer({ id, source }, [pc], hash)).toBeUndefined();
  expect(await alertComputer({ id, origin: laptop.origin }, [pc], hash)).toBeUndefined();
  expect(await alertComputer({ id }, both, hash)).toBeUndefined();
  expect(await alertComputer({ id }, [pc], hash)).toBe(pc.origin);
});
