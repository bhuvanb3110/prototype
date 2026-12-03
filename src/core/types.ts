// Shared types for the pipeline. Used by the Node server, the browser replay and the UI.

export type Speaker = 'rep' | 'prospect';

/** The moments the prototype can cue on. */
export type Moment = 'price_objection' | 'competitor' | 'hidden_objection' | 'next_step_missing';

/** One line of the synthetic call, as written by hand. */
export interface Line {
  id: string;
  speaker: Speaker;
  text: string;
  /** Hand label: which cue (if any) a good coach would raise on this line. Used only for scoring. */
  label?: Moment;
  /**
   * What the mock LLM answers for this line. Only read by the mock, never by the pipeline,
   * so the real LLM path sees exactly the same inputs.
   */
  mock?: { moment: Moment | 'none'; cue?: string };
}

/** A transcript chunk as an ASR system might emit it. Here it is simulated. */
export interface Chunk {
  seq: number;
  lineId: string;
  speaker: Speaker;
  /** Full text of the utterance so far (interim) or final text. */
  text: string;
  isFinal: boolean;
  /** Simulated call time in ms at which this chunk is emitted. */
  tCall: number;
}

export interface Detection {
  moment: Moment;
  /** 0..1, from hand-tuned rule weights. Not a calibrated probability. */
  confidence: number;
  matched: string[];
}

export type CueSource = 'fast' | 'slow' | 'fallback';

export interface Cue {
  id: string;
  moment: Moment;
  text: string;
  source: CueSource;
  lineId: string;
  priority: 'normal' | 'high';
  /** Call time when shown. */
  shownAtCall: number;
  /** Wall-clock ms the trigger chunk entered the pipeline (for detect→emit latency). */
  triggerWall: number;
  /** Trigger chunk in → cue decided, ms (includes the model call for slow cues). */
  detectMs: number;
}

export type SuppressReason = 'visible' | 'cooldown' | 'duplicate' | 'stale';

export type LlmStatus = 'start' | 'ok' | 'timeout' | 'error' | 'skipped';

export type PipelineEvent =
  | { kind: 'meta'; mode: 'server' | 'in-browser'; llm: string; speed: number; totalCallMs: number }
  | { kind: 'chunk'; chunk: Chunk }
  | { kind: 'cue'; action: 'show' | 'update'; cue: Cue }
  | { kind: 'cue'; action: 'clear'; cueId: string; why: 'dismissed' | 'expired' | 'replaced' }
  | { kind: 'suppressed'; moment: Moment; lineId: string; reason: SuppressReason; source: CueSource }
  | {
      kind: 'llm';
      lineId: string;
      status: LlmStatus;
      reason?: string;
      ms?: number;
      answer?: string;
      purpose: 'classify' | 'enrich';
    }
  /** Cue-gate state, so the UI can show the quiet period. Times are call-time ms. */
  | { kind: 'gate'; callNow: number; cooldownUntil: number }
  | { kind: 'stats'; stats: StatsSnapshot }
  | { kind: 'end' };

/** Events on the wire carry the sender's wall-clock time, so the client can measure transport. */
export type WireEvent = PipelineEvent & { sentAt: number };

export interface StageSummary {
  n: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface StatsSnapshot {
  stages: Record<string, StageSummary>;
  counters: Record<string, number>;
}
