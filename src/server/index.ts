// WebSocket server: one pipeline per connection. Detection and the cue decision happen here;
// the browser only renders events and sends "dismiss".
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { AnthropicLlm, DEFAULT_MOCK, MockLlm, type LlmClient } from '../core/llm.js';
import { Pipeline } from '../core/pipeline.js';
import type { WireEvent } from '../core/types.js';

const PORT = Number(process.env.PORT ?? 8787);
const DIST = join(process.cwd(), 'dist');
const key = process.env.ANTHROPIC_API_KEY;

function makeLlm(): LlmClient {
  // No key → mock. The demo never spends money unless you opt in.
  return key ? new AnthropicLlm(key, process.env.LLM_MODEL || undefined) : new MockLlm(DEFAULT_MOCK);
}

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

// Serves the built UI (npm run build) so `npm start` is a single process.
const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  let file = normalize(join(DIST, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(404).end('UI not built. Run `npm run dev` for development or `npm run build` first.');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server: http, path: '/ws' });

wss.on('connection', (ws: WebSocket) => {
  let pipeline: Pipeline | null = null;
  const send = (e: object) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ ...e, sentAt: Date.now() } satisfies Partial<WireEvent>));
  };

  ws.on('message', (raw) => {
    let msg: { type: string; speed?: number; cueId?: string };
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === 'start') {
      pipeline?.stop();
      const speed = Math.min(4, Math.max(0.5, Number(msg.speed) || 1));
      pipeline = new Pipeline({ llm: makeLlm(), mode: 'server', speed, emit: send });
      pipeline.start();
    } else if (msg.type === 'dismiss' && msg.cueId) {
      pipeline?.dismiss(msg.cueId);
    } else if (msg.type === 'stop') {
      pipeline?.stop();
    }
  });
  ws.on('close', () => pipeline?.stop());
});

http.listen(PORT, () => {
  console.log(`prototype server on http://localhost:${PORT}  (model: ${makeLlm().name})`);
});
