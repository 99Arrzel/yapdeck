import { useEffect, useState } from 'react';
import { Text, View } from 'react-native-web';
import { RefreshCw } from 'lucide-react';
import { s } from './ui';

const build = document.documentElement.dataset.build!;
type Status = 'checking' | 'current' | 'available' | 'failed';

export function AppUpdate({ blocked, reload }: { blocked: boolean; reload: () => void }) {
  const [status, setStatus] = useState<Status>('checking');
  const [attempt, check] = useState(0);
  useEffect(() => {
    // HEAD bypasses the offline shell. Check the host serving this UI, not the selected computer.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    setStatus('checking');
    async function latest() {
      try {
        const response = await fetch('/', { method: 'HEAD', cache: 'no-store', credentials: 'omit', signal: controller.signal });
        const version = response.headers.get('X-YapDeck-Web-Version');
        if (!response.ok || !version) return setStatus('failed');
        setStatus(version === build ? 'current' : 'available');
      } catch {
        setStatus('failed');
      } finally {
        clearTimeout(timer);
      }
    }
    void latest();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [attempt]);

  const available = status === 'available';
  const waiting = status === 'checking';
  const label = available ? 'Update now' : status === 'failed' ? 'Try again' : 'Check for updates';
  return <View style={s.card}>
    <View style={s.between}>
      <Text style={s.label}>YAPDECK</Text>
      <Text selectable style={s.caption}>Build {build.slice(0, 8)}</Text>
    </View>
    <View style={s.between}>
      <Text accessibilityLiveRegion="polite" style={[s.muted, { flex: 1 }]}>
        {waiting ? 'Checking…' : status === 'failed' ? 'Can’t check for updates.' : available ? 'Update available' : 'Up to date'}
      </Text>
      <button type="button" className="update-action" disabled={waiting || (available && blocked)}
        onClick={() => available ? reload() : check(value => value + 1)}>
        <RefreshCw size={15} aria-hidden />{label}
      </button>
    </View>
    {available && blocked && <Text style={s.caption}>Finish recording, sending or editing before updating.</Text>}
  </View>;
}
