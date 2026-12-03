import type { Line, Moment } from './types.js';
import { rng } from './timing.js';

export interface LlmRequest {
  purpose: 'classify' | 'enrich';
  line: Line;
  /** The last few lines before this one, oldest first. */
  context: Line[];
  /** For 'enrich': the moment the fast path already decided on. */
  moment?: Moment;
}

export interface LlmAnswer {
  moment: Moment | 'none';
  cue?: string;
}

export interface LlmClient {
  name: string;
  /** Must reject if `signal` aborts. */
  call(req: LlmRequest, signal: AbortSignal): Promise<LlmAnswer>;
}

const MOMENTS = ['price_objection', 'competitor', 'hidden_objection', 'none'] as const;

export function buildPrompt(req: LlmRequest): { system: string; user: string } {
  const system =
    'You help a sales rep during a live call by labelling one moment and writing a short cue. ' +
    'Reply with JSON only, no prose: {"moment": one of ' +
    MOMENTS.map((m) => `"${m}"`).join(', ') +
    ', "cue": imperative advice for the rep, at most 9 words}. ' +
    'Use "none" unless the prospect\'s latest line clearly signals the moment. ' +
    'hidden_objection means hesitation, risk or fit concerns that are not about price.';
  const ctx = req.context.map((l) => `${l.speaker.toUpperCase()}: ${l.text}`).join('\n');
  const task =
    req.purpose === 'enrich'
      ? `The moment is ${req.moment}. Write the best cue for it.`
      : 'Label the latest line.';
  const user = `Earlier:\n${ctx || '(start of call)'}\n\nLatest line:\n${req.line.speaker.toUpperCase()}: ${req.line.text}\n\n${task}`;
  return { system, user };
}

export function parseAnswer(raw: string): LlmAnswer {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in model reply');
  const obj = JSON.parse(m[0]) as { moment?: string; cue?: string };
  const moment = (MOMENTS as readonly string[]).includes(obj.moment ?? '') ? (obj.moment as LlmAnswer['moment']) : 'none';
  const cue = typeof obj.cue === 'string' ? obj.cue.split(/\s+/).slice(0, 12).join(' ') : undefined;
  return { moment, cue };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    });
  });
}

/**
 * Seed 135 is picked on purpose so one replay shows both fast answers and one timeout → fallback.
 * The latency distribution itself is a guess, not a measurement of any real model.
 */
export const DEFAULT_MOCK = { medianMs: 650, sigma: 0.55, seed: 135 };

/**
 * Mock model for the free demo. Latency is sampled from a log-normal distribution (seeded);
 * answers are canned per line in transcript.ts. Its timings are NOT real model timings, and the UI says so.
 */
export class MockLlm implements LlmClient {
  name: string;
  private rand: () => number;
  constructor(
    private opts: { medianMs: number; sigma: number; seed: number; latencyScale?: number } = DEFAULT_MOCK,
  ) {
    this.rand = rng(opts.seed);
    this.name = `mock (log-normal latency, median ${opts.medianMs} ms)`;
  }

  private sampleMs(): number {
    // Box–Muller for a standard normal, then log-normal around the median.
    const u = Math.max(this.rand(), 1e-9);
    const v = this.rand();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return this.opts.medianMs * Math.exp(this.opts.sigma * z) * (this.opts.latencyScale ?? 1);
  }

  async call(req: LlmRequest, signal: AbortSignal): Promise<LlmAnswer> {
    await sleep(this.sampleMs(), signal);
    if (req.purpose === 'enrich') {
      return { moment: req.moment!, cue: req.line.mock?.cue };
    }
    return req.line.mock ?? { moment: 'none' };
  }
}

/** Claude Haiku via the Messages API. Only used when ANTHROPIC_API_KEY is set on the server. */
export class AnthropicLlm implements LlmClient {
  name: string;
  constructor(
    private apiKey: string,
    private model = 'claude-haiku-5-5',
  ) {
    this.name = this.model;
  }

  async call(req: LlmRequest, signal: AbortSignal): Promise<LlmAnswer> {
    const { system, user } = buildPrompt(req);
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 60,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { content?: { type: string; text?: string }[] };
    const text = body.content?.find((c) => c.type === 'text')?.text ?? '';
    return parseAnswer(text);
  }
}
