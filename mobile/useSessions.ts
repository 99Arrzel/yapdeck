import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { Pairing } from '../shared';
import { request, type Snapshot } from './api';

export function useSessions(device: Pairing, selected: string | null) {
  const [state, setState] = useState<Snapshot>();
  const [offline, setOffline] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    let etag = '';
    let pending = false;
    let timer: number;
    async function poll() {
      if (pending || disposed || AppState.currentState === 'background') return;
      pending = true;
      try {
        const response = await request(device, `/state?session=${selected ?? ''}`, {
          headers: etag ? { 'If-None-Match': etag } : {},
        });
        if (response.status !== 304) {
          const result: Snapshot = await response.json();
          if (disposed) return;
          etag = response.headers.get('ETag') ?? '';
          setState(result);
        }
        if (!disposed) setOffline('');
      } catch (error) {
        if (!disposed) setOffline((error as Error).message);
      } finally {
        pending = false;
        if (!disposed) timer = setTimeout(poll, 2000);
      }
    }
    void poll();
    const listener = AppState.addEventListener('change', next => {
      clearTimeout(timer);
      if (next === 'active') void poll();
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      listener.remove();
    };
  }, [device, selected, revision]);
  return { state, offline, refresh: () => refresh(n => n + 1) };
}
