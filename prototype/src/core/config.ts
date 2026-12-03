/** Every tunable number in one place, so the README can point at it. */
export interface PipelineConfig {
  /** Fast-path confidence at or above which a template cue is shown with no model call. */
  cueAt: number;
  /** Fast-path confidence at or above which (and below cueAt) the slow path is asked. */
  askModelAt: number;
  /** Moments where a fast cue is shown immediately AND the model is asked for a better wording. */
  enrichMoments: string[];
  /** Hard timeout for one model call (wall ms). */
  llmTimeoutMs: number;
  /** Hard cap on model calls per replay, so a bug can't run up a bill. */
  maxLlmCallsPerRun: number;
  /** Below this fast-path confidence, a timed-out model call shows nothing instead of a fallback. */
  fallbackMinConfidence: number;

  // Cue presentation, in call-time ms
  /** Minimum time between two cues being shown. */
  cooldownAfterShowMs: number;
  /** Quiet time after a cue is dismissed or expires. */
  cooldownAfterClearMs: number;
  /** A cue disappears on its own after this long. */
  cueTtlMs: number;
  /** Same moment won't be cued again within this window. */
  dedupeWindowMs: number;
  /** A slow-path answer arriving this long after the line ended is dropped as stale. */
  staleAfterMs: number;
}

export const DEFAULT_CONFIG: PipelineConfig = {
  cueAt: 0.8,
  askModelAt: 0.4,
  enrichMoments: ['price_objection'],
  llmTimeoutMs: 1500,
  maxLlmCallsPerRun: 8,
  fallbackMinConfidence: 0.5,

  cooldownAfterShowMs: 10_000,
  cooldownAfterClearMs: 2_000,
  cueTtlMs: 8_000,
  dedupeWindowMs: 30_000,
  staleAfterMs: 4_000,
};
