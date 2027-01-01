const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ENROLLMENT = /^\/alerts\/([0-9a-f]{32})\/$/;
const FRESH_LINK = 'Use the bell in YapDeck to get a fresh setup link.';
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

const badge = document.querySelector('#badge');
const statusMessage = document.querySelector('#status');
const button = document.querySelector('#alert-action');
const yapdeckLink = document.querySelector('#yapdeck-link');
const sessionLink = document.querySelector('#session-link');
const expoUrl = `exp://${location.hostname}:8081`;

const labels = { enable: 'Enable alerts', test: 'Send test alert', refresh: 'Check again' };
let action;
let busy = false;
let registration;
let applicationServerKey;

function show(label, message, tone = '', next, pending) {
  badge.textContent = label;
  badge.dataset.tone = tone;
  statusMessage.textContent = message;
  action = next;
  button.textContent = labels[next] ?? pending ?? '';
  button.disabled = !next;
  button.hidden = !next && !pending;
}

function openLinks() {
  const id = location.hash.slice(1);
  const hasSession = UUID.test(id);
  yapdeckLink.href = expoUrl;
  yapdeckLink.hidden = hasSession;
  sessionLink.hidden = !hasSession;
  if (hasSession) sessionLink.href = `${expoUrl}/--/session/${id}?origin=${encodeURIComponent(location.origin)}`;
  else sessionLink.removeAttribute('href');
}

function blocked() {
  const settings = isIOS ? 'Settings → Notifications' : 'your browser’s site settings';
  show('Blocked', `Notifications are blocked. Allow them in ${settings}, then check again.`, 'error', 'refresh');
}

function offline() {
  show('Offline', 'Reconnect this device to the network and Tailscale, then check again.', 'error', 'refresh');
}

function needsSetup(expired = false) {
  show(expired ? 'Link expired' : 'Setup needed', `${expired ? 'This setup link is no longer usable. ' : 'Alerts are not set up for this device. '}${FRESH_LINK}`, expired ? 'error' : '');
}

function enabled(message = 'Alerts are on for this device. You can send another test below.') {
  show('On', message, 'ready', 'test');
}

class RequestFailure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(endpoint, body) {
  const options = body === undefined ? { cache: 'no-store' } : {
    cache: 'no-store',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  const response = await fetch(`/alerts/${endpoint}`, options);
  const json = await response.json().catch(() => null);
  if (!response.ok || !json || typeof json.error === 'string') {
    throw new RequestFailure(response.status, json?.error);
  }
  return json;
}

async function check() {
  if (Notification.permission === 'denied') return blocked();
  if (!navigator.onLine) return offline();
  show('Checking', 'Checking whether alerts are on for this device…');
  try {
    if (!registration) {
      await navigator.serviceWorker.register('/alerts/sw.js', { scope: '/alerts/' });
      registration = await navigator.serviceWorker.ready;
    }
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      const { enabled: active, paused } = await request('status', { subscription: subscription.toJSON() });
      if (active === true && paused) return show('Paused', 'This phone is linked. Turn on iPhone alerts from the YapDeck bell.', '', 'test');
      if (active === true) return enabled();
      if (active !== false) throw new Error('Invalid alert status');
    }
    if (!ENROLLMENT.test(location.pathname)) return needsSetup();
    if (!applicationServerKey) {
      const { publicKey } = await request('key');
      applicationServerKey = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (byte) => byte.charCodeAt(0));
    }
    show('Ready', 'Allow notifications on this device. Setup will send a test alert.', 'ready', 'enable');
  } catch {
    if (!navigator.onLine) return offline();
    show('Couldn’t check', 'Make sure this device can reach your private YapDeck link, then check again.', 'error', 'refresh');
  }
}

async function enable() {
  const code = ENROLLMENT.exec(location.pathname)?.[1];
  if (!code) return needsSetup();
  if (!navigator.onLine) return offline();
  show('Setting up', 'Waiting for notification permission and the setup test…', '', null, 'Enabling…');
  try {
    const permission = Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
    if (permission === 'denied') return blocked();
    if (permission !== 'granted') {
      return show('Not allowed', 'To receive alerts, tap Enable alerts and choose Allow.', 'error', 'enable');
    }
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    const { ok } = await request('subscribe', { code, subscription: subscription.toJSON() });
    if (ok !== true) throw new Error('Setup not confirmed');
    enabled('Alerts are on. Setup sent a test alert; look for the YapDeck notification.');
  } catch (error) {
    if (Notification.permission === 'denied') return blocked();
    if (!navigator.onLine) return offline();
    if (error instanceof RequestFailure && (error.status === 410
      || (/\b(?:link|code)\b/i.test(error.message) && /\b(?:expired|invalid|used|unknown)\b/i.test(error.message)))) {
      return needsSetup(true);
    }
    show('Setup failed', 'Couldn’t finish setup or send the first test. Try again, or get a fresh setup link from the YapDeck bell.', 'error', 'enable');
  }
}

async function sendTest() {
  if (Notification.permission === 'denied') return blocked();
  if (!navigator.onLine) return offline();
  show('Testing', 'Sending a test notification to this device…', '', null, 'Sending…');
  try {
    const subscription = await registration.pushManager.getSubscription();
    if (!subscription) return check();
    const { ok } = await request('test', { subscription: subscription.toJSON() });
    if (ok !== true) throw new Error('Test not confirmed');
    await check();
    if (action === 'test') status.textContent = 'Test alert sent. Look for the YapDeck notification.';
  } catch {
    if (!navigator.onLine) return offline();
    show('Test failed', 'Couldn’t send a test alert. Try again, or use the YapDeck bell to check your setup.', 'error', 'test');
  }
}

async function run(operation) {
  if (busy) return;
  busy = true;
  try {
    await operation();
  } finally {
    busy = false;
  }
}

function start() {
  openLinks();
  addEventListener('hashchange', openLinks);
  if (!isSecureContext) {
    return show('HTTPS required', 'Open your private HTTPS setup link from the bell in YapDeck.', 'error');
  }
  const iosVersion = isIOS && /\bOS (\d+)_(\d+)/.exec(navigator.userAgent);
  if (iosVersion && (+iosVersion[1] < 16 || (+iosVersion[1] === 16 && +iosVersion[2] < 4))) {
    return show('Update required', 'Home Screen notifications require iOS or iPadOS 16.4 or later.', 'error');
  }
  if (isIOS && !standalone) {
    document.querySelector('#install-steps').hidden = false;
    document.querySelector('#get-link').hidden = ENROLLMENT.test(location.pathname);
    document.querySelector('#install-note').hidden = false;
    return show('Install first', 'Use the Home Screen app to receive notifications on iOS or iPadOS 16.4 or later.');
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return show('Not supported', 'This browser can’t receive Web Push. Use Safari from the Home Screen on iOS 16.4 or later, or a desktop browser that supports Web Push.', 'error');
  }

  button.addEventListener('click', () => {
    if (action === 'enable') void run(enable);
    else if (action === 'test') void run(sendTest);
    else if (action === 'refresh') void run(check);
  });
  addEventListener('online', () => void run(check));
  addEventListener('offline', () => { if (!busy) offline(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void run(check);
  });
  void run(check);
}

start();
