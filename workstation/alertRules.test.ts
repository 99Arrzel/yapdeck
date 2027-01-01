import { expect, test } from 'bun:test';
import { accepts, defaults, desktopActive, parsePreferences } from './alertRules';

test('each destination gets its own event selection and can be muted without forgetting it', () => {
  const prefs = parsePreferences({
    phone: { enabled: true, events: ['failed', 'blocked'] },
    desktop: { enabled: true, events: ['started', 'completed', 'failed'] },
    quietAtDesk: true,
  })!;
  expect(accepts(prefs, 'phone', 'started')).toBe(false);
  expect(accepts(prefs, 'desktop', 'started')).toBe(true);
  expect(accepts(prefs, 'phone', 'blocked')).toBe(true);
  expect(accepts(prefs, 'desktop', 'blocked')).toBe(false);
  prefs.desktop.enabled = false;
  expect(accepts(prefs, 'desktop', 'failed')).toBe(false);
  expect(accepts(prefs, 'phone', 'failed')).toBe(true);
  prefs.desktop.enabled = true;
  expect(accepts(prefs, 'desktop', 'completed')).toBe(true);
});

test('do not replace working settings with an invalid or empty enabled event selection', () => {
  for (const events of [[], ['failed', 'failed'], ['unknown'], 'started']) {
    expect(parsePreferences({ ...defaults, phone: { enabled: true, events } })).toBeUndefined();
  }
  expect(parsePreferences({ ...defaults, phone: { enabled: false, events: [] } })?.phone.enabled).toBe(false);
  expect(parsePreferences({ ...defaults, quietAtDesk: 'false' })).toBeUndefined();
});

test('only an unlocked desktop used less than two minutes ago may quiet the phone', () => {
  expect(desktopActive('(false,)', '(uint64 119999,)')).toBe(true);
  expect(desktopActive('(false,)', '(uint64 120000,)')).toBe(false);
  expect(desktopActive('(true,)', '(uint64 0,)')).toBe(false);
  expect(desktopActive('', '(uint64 0,)')).toBe(false);
  expect(desktopActive('(false,)', '')).toBe(false);
});
