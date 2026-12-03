import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { DEFAULT_CONFIG } from '../core/config';
import { score } from '../core/score';
import { summarize } from '../core/stats';
import { TRANSCRIPT, TRANSCRIPT_TITLE } from '../core/transcript';
import type { Cue, Moment, StageSummary, StatsSnapshot, SuppressReason, WireEvent } from '../core/types';
import { inBrowserTransport, wsTransport, type Transport } from './transport';

const IN_BROWSER = import.meta.env.VITE_IN_BROWSER === '1';

const MOMENT_LABEL: Record<Moment, string> = {
  price_objection: 'Price concern',
  competitor: 'Competitor mentioned',
  hidden_objection: 'Hesitation',
  next_step_missing: 'No next step',
};
const SPEAKER = { rep: 'Jordan, rep', prospect: 'Dana, prospect' } as const;
const REASON: Record<SuppressReason, string> = {
  visible: 'another cue is on screen',
  cooldown: 'quiet period after the last cue',
  duplicate: 'same cue shown in the last 30 s',
  stale: 'answer came too late to be useful',
};

type Note =
  | { t: 'cue'; source: Cue['source']; moment: Moment; detectMs: number }
  | { t: 'held'; moment: Moment; reason: SuppressReason }
  | { t: 'model'; status: string; ms?: number; purpose: string; reason?: string }
  | { t: 'turn'; ms: number };

interface LineView {
  id: string;
  speaker: 'rep' | 'prospect';
  text: string;
  final: boolean;
}
interface LogEntry {
  at: number;
  lineId: string;
  text: string;
  tone: 'fast' | 'slow' | 'fallback' | 'muted';
}

interface State {
  run: 'idle' | 'running' | 'ended';
  mode?: string;
  llm?: string;
  speed: number;
  lines: LineView[];
  notes: Record<string, Note[]>;
  cue: (Cue & { shownPerf: number }) | null;
  quietUntilPerf: number;
  stats: StatsSnapshot | null;
  log: LogEntry[];
  startPerf: number;
  shown: { lineId: string; moment: Moment }[];
  held: { lineId: string; moment: Moment; reason: SuppressReason }[];
}

const initial: State = {
  run: 'idle',
  speed: 1,
  lines: [],
  notes: {},
  cue: null,
  quietUntilPerf: 0,
  stats: null,
  log: [],
  startPerf: 0,
  shown: [],
  held: [],
};

type Action = { type: 'event'; e: WireEvent; perf: number } | { type: 'note'; lineId: string; note: Note } | { type: 'reset'; speed: number };

function addNote(notes: State['notes'], lineId: string, n: Note): State['notes'] {
  return { ...notes, [lineId]: [...(notes[lineId] ?? []), n] };
}

function reducer(s: State, a: Action): State {
  if (a.type === 'reset') return { ...initial, speed: a.speed, run: 'running', startPerf: performance.now() };
  if (a.type === 'note') return { ...s, notes: addNote(s.notes, a.lineId, a.note) };
  const e = a.e;
  const at = (a.perf - s.startPerf) * s.speed;
  const log = (lineId: string, text: string, tone: LogEntry['tone']) => [{ at, lineId, text, tone }, ...s.log].slice(0, 60);
  switch (e.kind) {
    case 'meta':
      return { ...s, mode: e.mode, llm: e.llm, speed: e.speed, startPerf: a.perf };
    case 'chunk': {
      const c = e.chunk;
      const idx = s.lines.findIndex((l) => l.id === c.lineId);
      const v: LineView = { id: c.lineId, speaker: c.speaker, text: c.text, final: c.isFinal };
      const lines = idx === -1 ? [...s.lines, v] : s.lines.map((l, i) => (i === idx ? v : l));
      return { ...s, lines };
    }
    case 'cue':
      if (e.action === 'clear') return s.cue?.id === e.cueId ? { ...s, cue: null } : s;
      if (e.action === 'update') {
        return {
          ...s,
          cue: s.cue && s.cue.id === e.cue.id ? { ...s.cue, ...e.cue } : s.cue,
          log: log(e.cue.lineId, `Model improved the wording: “${e.cue.text}”`, 'slow'),
        };
      }
      return {
        ...s,
        cue: { ...e.cue, shownPerf: a.perf },
        shown: [...s.shown, { lineId: e.cue.lineId, moment: e.cue.moment }],
        notes: addNote(s.notes, e.cue.lineId, { t: 'cue', source: e.cue.source, moment: e.cue.moment, detectMs: e.cue.detectMs }),
        log: log(e.cue.lineId, `Showed “${MOMENT_LABEL[e.cue.moment]}” from ${sourceName(e.cue.source)}`, e.cue.source),
      };
    case 'gate':
      return { ...s, quietUntilPerf: a.perf + (e.cooldownUntil - e.callNow) / s.speed };
    case 'suppressed':
      return {
        ...s,
        held: [...s.held, { lineId: e.lineId, moment: e.moment, reason: e.reason }],
        notes: addNote(s.notes, e.lineId, { t: 'held', moment: e.moment, reason: e.reason }),
        log: log(e.lineId, `Held back “${MOMENT_LABEL[e.moment]}”: ${REASON[e.reason]}`, 'muted'),
      };
    case 'llm': {
      const what = e.purpose === 'enrich' ? 'reword the cue' : 'judge the line';
      const text =
        e.status === 'start'
          ? `Asked the model to ${what}`
          : e.status === 'ok'
            ? `Model replied in ${e.ms} ms: ${e.answer}`
            : e.status === 'timeout'
              ? `Model timed out (${e.reason}), so the rules decide`
              : e.status === 'skipped'
                ? `Skipped the model: ${e.reason}`
                : `Model error: ${e.reason}`;
      const notes = e.status === 'start' ? s.notes : addNote(s.notes, e.lineId, { t: 'model', status: e.status, ms: e.ms, purpose: e.purpose, reason: e.reason });
      return { ...s, notes, log: log(e.lineId, text, e.status === 'timeout' ? 'fallback' : e.status === 'skipped' ? 'muted' : 'slow') };
    }
    case 'stats':
      return { ...s, stats: e.stats };
    case 'end':
      return { ...s, run: 'ended' };
  }
}

function sourceName(src: Cue['source']): string {
  return src === 'fast' ? 'the rules' : src === 'slow' ? 'the model' : 'the rules, after a model timeout';
}

export function fmtMs(v: number | null | undefined): string {
  if (v === null || v === undefined) return '–';
  const a = Math.abs(v);
  const n = a < 1 ? v.toFixed(2) : a < 10 ? v.toFixed(1) : Math.round(v).toString();
  return n.replace('-', '−');
}

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Re-render on every animation frame while something is animating. */
function useFrame(active: boolean): number {
  const [t, setT] = useState(() => performance.now());
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const loop = () => {
      setT(performance.now());
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
  return t;
}

export default function App() {
  const [s, dispatch] = useReducer(reducer, initial);
  const [speed, setSpeed] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const client = useRef({ transport_ms: [] as number[], render_ms: [] as number[], cue_vs_turn_end_ms: [] as number[] });
  const finalAt = useRef(new Map<string, number>());
  const paintedAt = useRef(new Map<string, number>());
  const [, bump] = useReducer((x: number) => x + 1, 0);

  const onEvent = useCallback((e: WireEvent) => {
    const perf = performance.now();
    if (!IN_BROWSER) client.current.transport_ms.push(Math.max(0, Date.now() - e.sentAt));
    dispatch({ type: 'event', e, perf });

    if (e.kind === 'chunk' && e.chunk.isFinal) {
      finalAt.current.set(e.chunk.lineId, perf);
      const painted = paintedAt.current.get(e.chunk.lineId);
      if (painted !== undefined) {
        // The cue was on screen before the speaker finished: negative lead time.
        const ms = painted - perf;
        client.current.cue_vs_turn_end_ms.push(ms);
        dispatch({ type: 'note', lineId: e.chunk.lineId, note: { t: 'turn', ms } });
        paintedAt.current.delete(e.chunk.lineId);
      }
    }
    if (e.kind === 'cue' && e.action === 'show') {
      const lineId = e.cue.lineId;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const painted = performance.now();
          client.current.render_ms.push(painted - perf);
          const fin = finalAt.current.get(lineId);
          if (fin !== undefined) {
            const ms = painted - fin;
            client.current.cue_vs_turn_end_ms.push(ms);
            dispatch({ type: 'note', lineId, note: { t: 'turn', ms } });
          } else paintedAt.current.set(lineId, painted);
          bump();
        }),
      );
    }
  }, []);

  const transport = useMemo<Transport>(
    () => (IN_BROWSER ? inBrowserTransport(onEvent) : wsTransport(onEvent, setError)),
    [onEvent],
  );
  useEffect(() => () => transport.stop(), [transport]);

  const start = () => {
    setError(null);
    client.current = { transport_ms: [], render_ms: [], cue_vs_turn_end_ms: [] };
    finalAt.current.clear();
    paintedAt.current.clear();
    transport.stop();
    dispatch({ type: 'reset', speed });
    transport.start(speed);
  };

  const dismiss = useCallback(() => {
    if (s.cue) transport.dismiss(s.cue.id);
  }, [s.cue, transport]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismiss]);

  const now = useFrame(s.run === 'running' || !!s.cue);
  const transcriptEnd = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [s.lines, s.notes]);

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>Prototype</h1>
          <p className="disclaimer">
            Simulated call. A hand-written, fictional transcript is replayed at speaking pace. There is no audio, no speech
            recognition and no real customer data.
          </p>
        </div>
        <div className="controls">
          <div className="speed" role="radiogroup" aria-label="Replay speed">
            {[1, 1.5, 2].map((v) => (
              <button key={v} role="radio" aria-checked={speed === v} className={speed === v ? 'on' : ''} onClick={() => setSpeed(v)}>
                {v}×
              </button>
            ))}
          </div>
          <button className="primary" onClick={start}>
            {s.run === 'idle' ? 'Start the call' : 'Replay the call'}
          </button>
        </div>
      </header>

      {error && <p className="error">{error}</p>}

      <main className="grid">
        <section className="rep" aria-label="Rep's view">
          <CueStrip state={s} now={now} onDismiss={dismiss} />
          <div className="transcript" aria-live="off" ref={scroller}>
            <h2 className="pane-title">{TRANSCRIPT_TITLE}</h2>
            {s.lines.length === 0 && <p className="empty">Start the call to stream the transcript. Cues appear above it, one at a time.</p>}
            {s.lines.map((l) => (
              <TranscriptLine key={l.id} line={l} notes={s.notes[l.id] ?? []} />
            ))}
            <div ref={transcriptEnd} />
          </div>
        </section>

        <aside className="under" aria-label="Measurements">
          <h2 className="pane-title">What the pipeline did</h2>
          <RunInfo state={s} />
          <LatencyTable state={s} client={client.current} />
          <ModelCalls stats={s.stats} />
          <Outcome state={s} />
          <DecisionLog log={s.log} />
        </aside>
      </main>
    </div>
  );
}

function CueStrip({ state: s, now, onDismiss }: { state: State; now: number; onDismiss: () => void }) {
  const ttl = DEFAULT_CONFIG.cueTtlMs / s.speed;
  if (s.cue) {
    const left = Math.max(0, 1 - (now - s.cue.shownPerf) / ttl);
    return (
      <div className={`cue cue-${s.cue.source}`} role="status" aria-live="polite">
        <div className="cue-body">
          <p className="cue-kind">{MOMENT_LABEL[s.cue.moment]}</p>
          <p className="cue-text">{s.cue.text}</p>
          <p className="cue-src">
            {s.cue.source === 'fast' && `From the rules in ${fmtMs(s.cue.detectMs)} ms`}
            {s.cue.source === 'slow' && `From the model, ${fmtMs(s.cue.detectMs)} ms after the line ended`}
            {s.cue.source === 'fallback' && `Model was too slow, so the rules decided (${fmtMs(s.cue.detectMs)} ms)`}
          </p>
        </div>
        <button className="dismiss" onClick={onDismiss} aria-label="Dismiss cue (Escape)">
          Dismiss <kbd>Esc</kbd>
        </button>
        <div className="life" style={{ transform: `scaleX(${left})` }} aria-hidden />
      </div>
    );
  }
  const quiet = s.quietUntilPerf - now;
  return (
    <div className="cue cue-empty" role="status">
      <p className="cue-wait">
        {s.run === 'idle'
          ? 'Cues appear here, one at a time.'
          : quiet > 0
            ? `Quiet for ${Math.ceil(quiet / 1000)} s so cues don't pile up`
            : s.run === 'running'
              ? 'Listening'
              : 'Call ended'}
      </p>
      {quiet > 0 && <div className="quiet" style={{ transform: `scaleX(${Math.min(1, quiet / ((DEFAULT_CONFIG.cooldownAfterShowMs) / s.speed))})` }} aria-hidden />}
    </div>
  );
}

function TranscriptLine({ line, notes }: { line: LineView; notes: Note[] }) {
  return (
    <div className={`line line-${line.speaker}`}>
      <p className="who">{SPEAKER[line.speaker]}</p>
      <p className={line.final ? 'said' : 'said interim'}>{line.text}</p>
      {notes.length > 0 && (
        <ul className="notes">
          {notes.map((n, i) => (
            <li key={i} className={`note note-${noteTone(n)}`}>
              {noteText(n)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function noteTone(n: Note): string {
  if (n.t === 'cue') return n.source;
  if (n.t === 'model') return n.status === 'timeout' ? 'fallback' : n.status === 'skipped' ? 'muted' : 'slow';
  if (n.t === 'turn') return 'muted';
  return 'muted';
}

function noteText(n: Note): string {
  switch (n.t) {
    case 'cue':
      return `Cue: ${MOMENT_LABEL[n.moment].toLowerCase()} (${n.source === 'fast' ? 'rules' : n.source === 'slow' ? 'model' : 'fallback'})`;
    case 'held':
      return `Held back: ${REASON[n.reason]}`;
    case 'model':
      return n.status === 'ok'
        ? `Model ${n.purpose === 'enrich' ? 'reworded' : 'replied'} in ${n.ms} ms`
        : n.status === 'timeout'
          ? 'Model timed out'
          : n.status === 'skipped'
            ? 'Model not asked'
            : 'Model error';
    case 'turn':
      return n.ms < 0 ? `On screen ${fmtMs(-n.ms / 1000)} s before the turn ended` : `On screen ${fmtMs(n.ms)} ms after the turn ended`;
  }
}

function RunInfo({ state: s }: { state: State }) {
  if (!s.mode) return <p className="muted small">Nothing measured yet.</p>;
  const mock = s.llm?.startsWith('mock');
  return (
    <dl className="runinfo small">
      <div>
        <dt>Runs</dt>
        <dd>{s.mode === 'server' ? 'Node server, streamed over a WebSocket' : 'In this page (no server, no network hop)'}</dd>
      </div>
      <div>
        <dt>Model</dt>
        <dd>{mock ? 'Mock with simulated latency. No API calls, no cost.' : s.llm}</dd>
      </div>
      {s.speed !== 1 && (
        <div>
          <dt>Speed</dt>
          <dd>{s.speed}× (cooldowns speed up, model latency does not)</dd>
        </div>
      )}
    </dl>
  );
}

function LatencyTable({ state: s, client }: { state: State; client: Record<string, number[]> }) {
  const st = s.stats?.stages ?? {};
  const rows: [string, StageSummary | undefined, string?][] = [
    ['Rules check, per chunk', st.fast_path_ms],
    ['Model reply', st.llm_ms, s.llm?.startsWith('mock') ? 'simulated' : undefined],
    ['Chunk in → cue decided', st.detect_to_cue_ms],
    ['Server → browser', s.mode === 'in-browser' ? undefined : summarize(client.transport_ms), s.mode === 'in-browser' ? 'no hop here' : undefined],
    ['Received → on screen', summarize(client.render_ms)],
    ['Cue vs end of turn', summarize(client.cue_vs_turn_end_ms), 'negative = early'],
  ];
  return (
    <section className="block">
      <h3>Latency by stage, in ms</h3>
      <table className="lat">
        <thead>
          <tr>
            <th scope="col">Stage</th>
            <th scope="col">n</th>
            <th scope="col">p50</th>
            <th scope="col">p95</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, sum, note]) => (
            <tr key={name}>
              <th scope="row">
                {name}
                {note && <span className="tag">{note}</span>}
              </th>
              <td>{sum?.n ?? '–'}</td>
              <td>{fmtMs(sum?.p50)}</td>
              <td>{fmtMs(sum?.p95)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="foot">Samples are small. With n under 20, p95 is close to the maximum.</p>
    </section>
  );
}

function ModelCalls({ stats }: { stats: StatsSnapshot | null }) {
  const c = stats?.counters ?? {};
  const chunks = (c.chunks_interim ?? 0) + (c.chunks_final ?? 0);
  const finals = c.chunks_final ?? 0;
  const calls = c.llm_calls ?? 0;
  const max = Math.max(chunks, 1);
  const rows: [string, number, string][] = [
    ['Model on every chunk', chunks, 'base'],
    ['Model once per finished line', finals, 'base'],
    ['This pipeline', calls, 'ours'],
  ];
  return (
    <section className="block">
      <h3>Model calls</h3>
      <div className="bars">
        {rows.map(([label, n, cls]) => (
          <div className="bar-row" key={label}>
            <span className="bar-label">{label}</span>
            <span className="bar-track">
              <span className={`bar bar-${cls}`} style={{ width: `${(n / max) * 100}%` }} />
            </span>
            <span className="bar-n">{n}</span>
          </div>
        ))}
      </div>
      <p className="foot">
        {chunks > 0
          ? `${chunks - calls} of ${chunks} chunks needed no model call. Skipped because the cue couldn't be shown anyway: ${c.llm_skipped_gate ?? 0}. Timed out: ${c.llm_timeout ?? 0}.`
          : 'Counts fill in as the call streams.'}
      </p>
    </section>
  );
}

function Outcome({ state: s }: { state: State }) {
  if (s.run !== 'ended') return null;
  const r = score(TRANSCRIPT, { shown: s.shown, suppressed: s.held });
  return (
    <section className="block">
      <h3>Against my hand labels</h3>
      <p className="small">
        {r.labelled} labelled moments: {r.cued} cued, {r.heldBack} held back by the one-cue rule, {r.missed} missed. {r.falseCues} cues on
        unlabelled lines. One scripted call is a smoke test, not an accuracy claim.
      </p>
    </section>
  );
}

function DecisionLog({ log }: { log: LogEntry[] }) {
  return (
    <section className="block">
      <h3>Decisions, newest first</h3>
      {log.length === 0 ? (
        <p className="muted small">Every cue, model call and held-back cue is listed here.</p>
      ) : (
        <ol className="log">
          {log.map((l, i) => (
            <li key={log.length - i} className={`log-${l.tone}`}>
              <span className="log-at">{clock(l.at)}</span>
              <span className="log-line">{l.lineId}</span>
              <span>{l.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
