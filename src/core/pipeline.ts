import { DEFAULT_CONFIG, type PipelineConfig } from './config.js';
import { detect, newFastPathState, TEMPLATES, type FastPathState } from './fastPath.js';
import type { LlmClient } from './llm.js';
import { Stats } from './stats.js';
import { DEFAULT_TIMING, simulateChunks, type TimingConfig } from './timing.js';
import { TRANSCRIPT } from './transcript.js';
import type { Chunk, Cue, CueSource, Detection, Line, Moment, PipelineEvent, SuppressReason } from './types.js';

export interface PipelineOptions {
  llm: LlmClient;
  emit: (e: PipelineEvent) => void;
  mode: 'server' | 'in-browser';
  /** Replay speed. Call-time rules (cooldowns, TTL) scale with it; model latency does not. */
  speed?: number;
  config?: Partial<PipelineConfig>;
  timing?: Partial<TimingConfig>;
  lines?: Line[];
  /** Monotonic wall clock in ms. Injectable for tests. */
  now?: () => number;
}

/**
 * The whole detection + decision pipeline. Runs unchanged in Node (behind a WebSocket) and in the
 * browser (for the hosted replay). It decides which cue is visible; the UI only renders and dismisses.
 */
export class Pipeline {
  readonly stats = new Stats();
  readonly chunks: Chunk[];
  private cfg: PipelineConfig;
  private speed: number;
  private lines: Line[];
  private lineById: Map<string, Line>;
  private now: () => number;
  private startWall = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private aborts = new Set<AbortController>();
  private fp: FastPathState = newFastPathState();

  // Per-run state
  private handled = new Set<string>(); // `${lineId}:${moment}`
  private lineCued = new Set<string>();
  private lineEndCall = new Map<string, number>();
  private llmCalls = 0;
  private pendingLlm = 0;
  private chunksDone = 0;
  private ended = false;

  // Presentation state ("cue gate")
  private visible: Cue | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private cooldownUntil = 0;
  private lastShownByMoment = new Map<Moment, number>();
  private cueSeq = 0;

  constructor(private opts: PipelineOptions) {
    this.cfg = { ...DEFAULT_CONFIG, ...opts.config };
    this.speed = opts.speed ?? 1;
    this.lines = opts.lines ?? TRANSCRIPT;
    this.lineById = new Map(this.lines.map((l) => [l.id, l]));
    this.now = opts.now ?? (() => performance.now());
    this.chunks = simulateChunks(this.lines, { ...DEFAULT_TIMING, ...opts.timing });
  }

  start(): void {
    const total = this.chunks[this.chunks.length - 1]?.tCall ?? 0;
    this.emit({ kind: 'meta', mode: this.opts.mode, llm: this.opts.llm.name, speed: this.speed, totalCallMs: total });
    this.startWall = this.now();
    for (const chunk of this.chunks) {
      this.later(chunk.tCall / this.speed, () => this.onChunk(chunk));
    }
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const a of this.aborts) a.abort();
    this.aborts.clear();
    this.ended = true;
  }

  /** Called by the UI (over the socket, or directly in the browser). */
  dismiss(cueId: string): void {
    if (this.visible?.id === cueId) this.clear('dismissed');
  }

  callNow(): number {
    return (this.now() - this.startWall) * this.speed;
  }

  // ---------------------------------------------------------------- stream

  private onChunk(chunk: Chunk): void {
    const tIn = this.now();
    this.emit({ kind: 'chunk', chunk });
    this.stats.inc(chunk.isFinal ? 'chunks_final' : 'chunks_interim');
    if (chunk.isFinal) this.lineEndCall.set(chunk.lineId, chunk.tCall);

    const t0 = this.now();
    const dets = detect(chunk.text, chunk.speaker, this.fp);
    this.stats.record('fast_path_ms', this.now() - t0);

    const ambiguous: Detection[] = [];
    for (const det of dets) {
      const key = `${chunk.lineId}:${det.moment}`;
      if (this.handled.has(key)) continue;

      if (det.confidence >= this.cfg.cueAt) {
        this.handled.add(key);
        const cue = this.offer(det.moment, TEMPLATES[det.moment], 'fast', chunk.lineId, tIn);
        if (cue && this.cfg.enrichMoments.includes(det.moment)) {
          void this.askModel('enrich', chunk.lineId, det, tIn, cue.id);
        }
      } else if (det.confidence >= this.cfg.askModelAt && chunk.isFinal) {
        // Ambiguous: only judged on the final text, so we pay for one call per line, not per interim.
        this.handled.add(key);
        ambiguous.push(det);
      }
    }

    if (ambiguous.length && !this.lineCued.has(chunk.lineId)) {
      const best = ambiguous.sort((a, b) => b.confidence - a.confidence)[0];
      const blocked: SuppressReason | null = this.gateWouldBlock('normal')
        ? this.visible
          ? 'visible'
          : 'cooldown'
        : this.recentlyShown(best.moment)
          ? 'duplicate'
          : null;
      if (blocked) {
        // Don't spend a model call on a cue the rep would not be shown anyway.
        this.stats.inc('llm_skipped_gate');
        const why = blocked === 'duplicate' ? `${best.moment} cued <${this.cfg.dedupeWindowMs / 1000}s ago` : `cue ${blocked}`;
        this.emit({ kind: 'llm', lineId: chunk.lineId, status: 'skipped', reason: why, purpose: 'classify' });
        this.suppress(best.moment, chunk.lineId, blocked, 'slow');
      } else {
        void this.askModel('classify', chunk.lineId, best, tIn);
      }
    }

    this.chunksDone++;
    this.emitStats();
    this.maybeEnd();
  }

  // ---------------------------------------------------------------- slow path

  private async askModel(
    purpose: 'classify' | 'enrich',
    lineId: string,
    det: Detection,
    tIn: number,
    cueId?: string,
  ): Promise<void> {
    const line = this.lineById.get(lineId)!;
    if (this.llmCalls >= this.cfg.maxLlmCallsPerRun) {
      this.stats.inc('llm_skipped_cap');
      this.emit({ kind: 'llm', lineId, status: 'skipped', reason: 'per-run cap', purpose });
      if (purpose === 'classify') this.fallback(det, lineId, tIn);
      return;
    }

    this.llmCalls++;
    this.pendingLlm++;
    this.stats.inc('llm_calls');
    this.emit({ kind: 'llm', lineId, status: 'start', purpose });

    const idx = this.lines.indexOf(line);
    const context = this.lines.slice(Math.max(0, idx - 3), idx);
    const ac = new AbortController();
    this.aborts.add(ac);
    const timer = setTimeout(() => ac.abort(), this.cfg.llmTimeoutMs);
    const t0 = this.now();

    try {
      const ans = await this.opts.llm.call({ purpose, line, context, moment: det.moment }, ac.signal);
      const ms = this.now() - t0;
      if (this.ended) return;
      this.stats.inc('llm_ok');
      this.stats.record('llm_ms', ms);
      this.emit({ kind: 'llm', lineId, status: 'ok', ms: Math.round(ms), answer: `${ans.moment}${ans.cue ? ` — "${ans.cue}"` : ''}`, purpose });

      if (purpose === 'enrich') {
        const current = this.visible as Cue | null; // may have changed while we awaited
        if (current && current.id === cueId && ans.cue) {
          const updated: Cue = { ...current, text: ans.cue, source: 'slow' };
          this.visible = updated;
          this.stats.inc('cues_enriched');
          this.emit({ kind: 'cue', action: 'update', cue: updated });
        }
        return;
      }

      if (ans.moment === 'none') {
        this.stats.inc('llm_said_none');
        return;
      }
      if (this.isStale(lineId)) return this.suppress(ans.moment, lineId, 'stale', 'slow');
      this.offer(ans.moment, ans.cue || TEMPLATES[ans.moment], 'slow', lineId, tIn);
    } catch (err) {
      if (this.ended) return;
      const timedOut = ac.signal.aborted;
      this.stats.inc(timedOut ? 'llm_timeout' : 'llm_error');
      this.emit({
        kind: 'llm',
        lineId,
        status: timedOut ? 'timeout' : 'error',
        reason: timedOut ? `> ${this.cfg.llmTimeoutMs} ms` : String((err as Error).message ?? err),
        purpose,
      });
      // Enrich failure: the fast cue is already on screen, nothing to do.
      if (purpose === 'classify') this.fallback(det, lineId, tIn);
    } finally {
      clearTimeout(timer);
      this.aborts.delete(ac);
      this.pendingLlm--;
      this.emitStats();
      this.maybeEnd();
    }
  }

  private fallback(det: Detection, lineId: string, tIn: number): void {
    if (det.confidence < this.cfg.fallbackMinConfidence) {
      this.stats.inc('fallback_dropped_low_conf');
      return;
    }
    if (this.isStale(lineId)) return this.suppress(det.moment, lineId, 'stale', 'fallback');
    this.offer(det.moment, TEMPLATES[det.moment], 'fallback', lineId, tIn);
  }

  private isStale(lineId: string): boolean {
    const end = this.lineEndCall.get(lineId);
    return end !== undefined && this.callNow() - end > this.cfg.staleAfterMs;
  }

  // ---------------------------------------------------------------- cue gate

  private recentlyShown(moment: Moment): boolean {
    const last = this.lastShownByMoment.get(moment);
    return last !== undefined && this.callNow() - last < this.cfg.dedupeWindowMs;
  }

  private gateWouldBlock(priority: Cue['priority']): boolean {
    if (priority === 'high') return this.visible?.priority === 'high';
    return this.visible !== null || this.callNow() < this.cooldownUntil;
  }

  /** The single place that decides whether a cue reaches the rep. */
  private offer(moment: Moment, text: string, source: CueSource, lineId: string, triggerWall: number): Cue | null {
    const now = this.callNow();
    const priority: Cue['priority'] = moment === 'next_step_missing' ? 'high' : 'normal';

    if (this.recentlyShown(moment)) {
      this.suppress(moment, lineId, 'duplicate', source);
      return null;
    }
    if (this.gateWouldBlock(priority)) {
      this.suppress(moment, lineId, this.visible ? 'visible' : 'cooldown', source);
      return null;
    }
    if (this.visible) this.clear('replaced');

    const detectMs = this.now() - triggerWall;
    const cue: Cue = { id: `c${++this.cueSeq}`, moment, text, source, lineId, priority, shownAtCall: now, triggerWall, detectMs };
    this.visible = cue;
    this.lineCued.add(lineId);
    this.cooldownUntil = now + this.cfg.cooldownAfterShowMs;
    this.lastShownByMoment.set(moment, now);
    this.stats.inc('cues_shown');
    this.stats.inc(`cues_${source}`);
    this.stats.record('detect_to_cue_ms', detectMs);
    this.emit({ kind: 'cue', action: 'show', cue });
    this.emitGate();

    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = this.later(this.cfg.cueTtlMs / this.speed, () => {
      if (this.visible?.id === cue.id) this.clear('expired');
    });
    return cue;
  }

  private clear(why: 'dismissed' | 'expired' | 'replaced'): void {
    if (!this.visible) return;
    const id = this.visible.id;
    this.visible = null;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.cooldownUntil = Math.max(this.cooldownUntil, this.callNow() + this.cfg.cooldownAfterClearMs);
    this.stats.inc(`cues_${why}`);
    this.emit({ kind: 'cue', action: 'clear', cueId: id, why });
    this.emitGate();
    this.emitStats();
  }

  private suppress(moment: Moment, lineId: string, reason: SuppressReason, source: CueSource): void {
    this.stats.inc(`suppressed_${reason}`);
    this.emit({ kind: 'suppressed', moment, lineId, reason, source });
  }

  // ---------------------------------------------------------------- plumbing

  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private emit(e: PipelineEvent): void {
    this.opts.emit(e);
  }

  private emitGate(): void {
    this.emit({ kind: 'gate', callNow: this.callNow(), cooldownUntil: this.cooldownUntil });
  }

  private emitStats(): void {
    this.emit({ kind: 'stats', stats: this.stats.snapshot() });
  }

  private maybeEnd(): void {
    if (!this.ended && this.chunksDone === this.chunks.length && this.pendingLlm === 0) {
      this.ended = true;
      this.emit({ kind: 'end' });
    }
  }
}
