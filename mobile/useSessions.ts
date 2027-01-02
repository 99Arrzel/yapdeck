import { useEffect, useState } from 'react';
import type { Pairing } from '../shared';
import { request, type Snapshot } from './api';

export function useSessions(device: Pairing, selected: string | null) {
  return usePoll<Snapshot>(device, `/state?session=${selected ?? ''}`, 2000);
}

export function usePoll<T>(device: Pairing, path: string | null, interval: number) {
  const [state, setState] = useState<T>();
  const [offline, setOffline] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!path) return;
    const endpoint = path;
    let disposed = false;
    let etag = '';
    let pending = false;
    let timer: number;
    async function poll() {
      if (pending || disposed || document.hidden) return;
      pending = true;
      try {
        const response = await request(device, endpoint, {
          headers: etag ? { 'If-None-Match': etag } : {},
        });
        if (response.status !== 304) {
          const result: T = await response.json();
          if (disposed) return;
          etag = response.headers.get('ETag') ?? '';
          setState(result);
        }
        if (!disposed) setOffline('');
      } catch (error) {
        if (!disposed) setOffline((error as Error).message);
      } finally {
        pending = false;
        if (!disposed) timer = setTimeout(poll, interval);
      }
    }
    void poll();
    function resume() {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [device, path, interval, revision]);
  return { state, offline, refresh: () => refresh(n => n + 1) };
}
