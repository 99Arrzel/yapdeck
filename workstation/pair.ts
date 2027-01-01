import QRCode from 'qrcode';
import { invite, revoke } from './auth';

const arg = process.argv[2];
if (arg === '--revoke') {
  revoke();
  console.log('Phone and outstanding invitation revoked.');
} else if (arg === '--web') {
  const code = JSON.stringify({ origin: 'http://127.0.0.1:8787', token: invite() });
  console.log(`Open on this workstation within five minutes:\nhttp://localhost:8081/#${encodeURIComponent(code)}`);
} else {
  let origin = arg;
  if (!origin) {
    const { stdout, exitCode } = Bun.spawnSync(['tailscale', 'status', '--json']);
    if (exitCode !== 0) throw new Error('Start Tailscale or supply your private HTTPS URL.');
    const host = JSON.parse(stdout.toString()).Self.DNSName.replace(/\.$/, '');
    origin = `https://${host}:8443`;
  }
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin.replace(/\/$/, '')) {
    throw new Error('Use an HTTPS origin without a path.');
  }
  console.log(`Pair with ${url.origin} · one use · expires in five minutes. Keep this code private.`);
  console.log(await QRCode.toString(JSON.stringify({ origin: url.origin, token: invite() }), {
    type: 'terminal', small: true, errorCorrectionLevel: 'L',
  }));
}
