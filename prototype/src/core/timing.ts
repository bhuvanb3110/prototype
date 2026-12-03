import type { Chunk, Line } from './types.js';

/** Small seeded PRNG (mulberry32) so every replay has identical timing. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TimingConfig {
  /** Average speaking rate. ~150 wpm is typical conversational English. */
  wordsPerMinute: number;
  /** ± fraction of jitter per word. */
  wordJitter: number;
  /** Emit an interim chunk every N words. */
  wordsPerInterim: number;
  /** Silence between turns, ms (uniform in range). */
  turnGapMs: [number, number];
  /** Simulated endpointing delay: time after the last word before the final is emitted. */
  endpointMs: number;
  seed: number;
}

export const DEFAULT_TIMING: TimingConfig = {
  wordsPerMinute: 155,
  wordJitter: 0.25,
  wordsPerInterim: 2,
  turnGapMs: [350, 900],
  endpointMs: 300,
  seed: 7,
};

/**
 * Turn the transcript into a timed stream of interim and final chunks, the way a streaming
 * speech-to-text service would deliver them. This is a simulation: there is no audio and no ASR.
 * Simplification: interim text only grows, it is never revised.
 */
export function simulateChunks(lines: Line[], cfg: TimingConfig = DEFAULT_TIMING): Chunk[] {
  const rand = rng(cfg.seed);
  const msPerWord = 60_000 / cfg.wordsPerMinute;
  const out: Chunk[] = [];
  let t = 500;
  let seq = 0;

  for (const line of lines) {
    const words = line.text.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      t += msPerWord * (1 + (rand() * 2 - 1) * cfg.wordJitter);
      const isLast = i === words.length - 1;
      if ((i + 1) % cfg.wordsPerInterim === 0 && !isLast) {
        out.push({
          seq: seq++,
          lineId: line.id,
          speaker: line.speaker,
          text: words.slice(0, i + 1).join(' '),
          isFinal: false,
          tCall: Math.round(t),
        });
      }
    }
    t += cfg.endpointMs;
    out.push({ seq: seq++, lineId: line.id, speaker: line.speaker, text: line.text, isFinal: true, tCall: Math.round(t) });
    t += cfg.turnGapMs[0] + rand() * (cfg.turnGapMs[1] - cfg.turnGapMs[0]);
  }
  return out;
}
