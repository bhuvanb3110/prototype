import { describe, expect, it } from 'vitest';
import { detect, newFastPathState } from '../src/core/fastPath';
import { parseAnswer } from '../src/core/llm';
import { Pipeline } from '../src/core/pipeline';
import { percentile } from '../src/core/stats';
import { simulateChunks } from '../src/core/timing';
import { TRANSCRIPT } from '../src/core/transcript';
import type { LlmClient } from '../src/core/llm';
import type { PipelineEvent } from '../src/core/types';

const top = (text: string, speaker: 'rep' | 'prospect' = 'prospect') =>
  detect(text, speaker, newFastPathState()).sort((a, b) => b.confidence - a.confidence)[0];

describe('fast path', () => {
  it('fires confidently on a clear price objection', () => {
    expect(top("that's a lot more than we set aside")).toMatchObject({ moment: 'price_objection', confidence: 0.9 });
  });
  it('ignores the rep talking about pricing', () => {
    expect(top('the pricing page lists the tiers', 'rep')).toBeUndefined();
  });
  it('treats a negated price mention as ambiguous', () => {
    const d = detect("Price isn't really the issue", 'prospect', newFastPathState()).find((x) => x.moment === 'price_objection')!;
    expect(d.confidence).toBeLessThan(0.8);
    expect(d.matched).toContain('negated');
  });
  it('flags a wrap-up only if no next step was mentioned', () => {
    const s = newFastPathState();
    expect(detect('anything else before we wrap up?', 'rep', s).map((d) => d.moment)).toContain('next_step_missing');
    const s2 = newFastPathState();
    detect("I'll send a calendar invite for Tuesday", 'rep', s2);
    expect(detect('anything else before we wrap up?', 'rep', s2).map((d) => d.moment)).not.toContain('next_step_missing');
  });
});

describe('timing simulation', () => {
  it('is deterministic and monotonic, with one final per line', () => {
    const a = simulateChunks(TRANSCRIPT);
    expect(a).toEqual(simulateChunks(TRANSCRIPT));
    for (let i = 1; i < a.length; i++) expect(a[i].tCall).toBeGreaterThan(a[i - 1].tCall);
    expect(a.filter((c) => c.isFinal)).toHaveLength(TRANSCRIPT.length);
  });
});

describe('helpers', () => {
  it('nearest-rank percentile', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNull();
  });
  it('parses a model reply and rejects unknown labels', () => {
    expect(parseAnswer('```json\n{"moment":"competitor","cue":"Ask why"}\n```')).toEqual({ moment: 'competitor', cue: 'Ask why' });
    expect(parseAnswer('{"moment":"banana"}').moment).toBe('none');
  });
});

/** Runs a full replay fast, with a stub model. */
function run(llm: LlmClient): Promise<PipelineEvent[]> {
  return new Promise((resolve) => {
    const events: PipelineEvent[] = [];
    const p = new Pipeline({
      llm,
      mode: 'in-browser',
      speed: 50,
      config: { llmTimeoutMs: 20 },
      emit: (e) => {
        events.push(e);
        if (e.kind === 'end') resolve(events);
      },
    });
    p.start();
  });
}

describe('pipeline', () => {
  const quick: LlmClient = { name: 'stub', call: async (req) => req.line.mock ?? { moment: 'none' } };
  const hang: LlmClient = {
    name: 'hang',
    call: (_req, signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')))),
  };

  it('never has two cues visible at once', async () => {
    const ev = await run(quick);
    let visible = 0;
    for (const e of ev) {
      if (e.kind === 'cue' && e.action === 'show') visible++;
      if (e.kind === 'cue' && e.action === 'clear') visible--;
      expect(visible).toBeLessThanOrEqual(1);
    }
  });

  it('makes far fewer model calls than chunks', async () => {
    const ev = await run(quick);
    const chunks = ev.filter((e) => e.kind === 'chunk').length;
    const calls = ev.filter((e) => e.kind === 'llm' && e.status === 'start').length;
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(chunks / 10);
  });

  it('falls back to a template cue when the model times out', async () => {
    const ev = await run(hang);
    expect(ev.some((e) => e.kind === 'llm' && e.status === 'timeout')).toBe(true);
    expect(ev.some((e) => e.kind === 'cue' && e.action === 'show' && e.cue.source === 'fallback')).toBe(true);
  });
});
