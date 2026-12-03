import { DEFAULT_MOCK, MockLlm } from '../core/llm';
import { Pipeline } from '../core/pipeline';
import type { WireEvent } from '../core/types';

export interface Transport {
  kind: 'server' | 'in-browser';
  start(speed: number): void;
  dismiss(cueId: string): void;
  stop(): void;
}

/** Talks to the Node server over a WebSocket. */
export function wsTransport(onEvent: (e: WireEvent) => void, onError: (msg: string) => void): Transport {
  let ws: WebSocket | null = null;
  const open = (): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      if (ws && ws.readyState === WebSocket.OPEN) return resolve(ws);
      const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      sock.onopen = () => resolve(sock);
      sock.onerror = () => reject(new Error('Could not reach the server. Start it with `npm run dev`.'));
      sock.onmessage = (m) => onEvent(JSON.parse(m.data));
      ws = sock;
    });
  return {
    kind: 'server',
    start(speed) {
      open().then((s) => s.send(JSON.stringify({ type: 'start', speed })), (e) => onError(e.message));
    },
    dismiss(cueId) {
      ws?.send(JSON.stringify({ type: 'dismiss', cueId }));
    },
    stop() {
      ws?.send(JSON.stringify({ type: 'stop' }));
    },
  };
}

/** Runs the same pipeline inside the page, with the mock model. Used for the hosted replay. */
export function inBrowserTransport(onEvent: (e: WireEvent) => void): Transport {
  let p: Pipeline | null = null;
  return {
    kind: 'in-browser',
    start(speed) {
      p?.stop();
      p = new Pipeline({
        llm: new MockLlm(DEFAULT_MOCK),
        mode: 'in-browser',
        speed,
        emit: (e) => onEvent({ ...e, sentAt: Date.now() } as WireEvent),
      });
      p.start();
    },
    dismiss(cueId) {
      p?.dismiss(cueId);
    },
    stop() {
      p?.stop();
    },
  };
}
