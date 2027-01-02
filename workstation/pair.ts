import QRCode from 'qrcode';
import { invite, revoke } from './auth';

const args = process.argv.slice(2);
if (args[0] === '--revoke') {
  revoke();
  console.log('Phone and outstanding invitation revoked.');
} else {
  const keep = args.includes('--keep-alerts');
  const text = args.includes('--text');
  const urls = args.filter(arg => arg !== '--keep-alerts' && arg !== '--text');
  if (urls.length > 1 || urls[0]?.startsWith('-')) throw new Error('Usage: bun run pair [--keep-alerts] [--text] [https://your-workstation:8443]');
  let origin = urls[0];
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
  console.log(`Open ${url.origin}/ in Safari → Share → Add to Home Screen. Launch YapDeck from its icon.`);
  console.log(`${text ? 'Paste' : 'Scan'} inside YapDeck. One use, valid for five minutes. Keep this code private.`);
  console.log(keep ? 'Replaces the old pairing but keeps its alerts. Only use this when moving your own phone.' :
    'Replaces the previous pairing and clears its alerts. To keep them on this phone, use --keep-alerts.');
  const code = JSON.stringify({ origin: url.origin, token: invite(keep) });
  console.log(text ? code : await QRCode.toString(code, { type: 'terminal', small: true, errorCorrectionLevel: 'L' }));
}
