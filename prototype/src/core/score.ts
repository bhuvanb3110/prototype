import type { Line, Moment, SuppressReason } from './types.js';

export interface ScoreInput {
  shown: { lineId: string; moment: Moment }[];
  suppressed: { lineId: string; moment: Moment; reason: SuppressReason }[];
}

export interface Score {
  labelled: number;
  cued: number;
  /** Labelled moments deliberately held back by the one-cue-at-a-time rules. */
  heldBack: number;
  missed: number;
  /** Cues shown on lines with no matching label. */
  falseCues: number;
  rows: { lineId: string; label: Moment; outcome: 'cued' | 'held back' | 'missed' }[];
}

/** Compare what the rep was shown against the hand labels in transcript.ts. */
export function score(lines: Line[], input: ScoreInput): Score {
  const shownKey = new Set(input.shown.map((s) => `${s.lineId}:${s.moment}`));
  const heldKey = new Set(input.suppressed.map((s) => `${s.lineId}:${s.moment}`));
  const rows: Score['rows'] = [];
  for (const l of lines) {
    if (!l.label) continue;
    const k = `${l.id}:${l.label}`;
    rows.push({ lineId: l.id, label: l.label, outcome: shownKey.has(k) ? 'cued' : heldKey.has(k) ? 'held back' : 'missed' });
  }
  const labelled = new Set(lines.filter((l) => l.label).map((l) => `${l.id}:${l.label}`));
  return {
    labelled: rows.length,
    cued: rows.filter((r) => r.outcome === 'cued').length,
    heldBack: rows.filter((r) => r.outcome === 'held back').length,
    missed: rows.filter((r) => r.outcome === 'missed').length,
    falseCues: input.shown.filter((s) => !labelled.has(`${s.lineId}:${s.moment}`)).length,
    rows,
  };
}
