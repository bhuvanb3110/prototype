# Prototype

A prototype of one problem in live sales coaching: **deciding, within a fraction of a second, whether to show a rep a cue during a call, and keeping that cue quiet enough not to distract them.**

> **Everything here is simulated.** The call is a short, fictional transcript I wrote. It is replayed in timed chunks the way a streaming speech-to-text service might deliver them. There is no audio, no speech recognition, and no real customer or call data. All company, product and person names are made up.

I haven't built live speech systems before. This is a sketch of how I'd approach the problem: what I'd make fast, what I'd make slow, and how I'd check the difference.

**Hosted replay:** https://claude.ai/artifact/JV32unzeMQfYEZvfBzeuoT (runs fully in the browser with the mock model)
**Recording:** `docs/demo.mp4`

---

## What it does

```
 simulated transcript ──► chunks (interim + final, ~155 wpm)
                              │
                              ▼
                      fast path: rules           < 1 ms per chunk, runs on every interim
                       │          │        │
              confident │  ambiguous│        │ nothing
                       ▼          ▼        ▼
               template cue   slow path   (ignore)
               right away     (model)     
                   │           │ 1.5 s timeout → fallback to the rule's template, or nothing
                   ▼           ▼
                 cue gate: one cue at a time, cooldown, de-dupe, drop stale answers
                       │
                       ▼
                 rep's screen  ──► latency panel (per-stage p50 / p95, calls avoided)
```

The UI has two panes:

- **Rep's view.** One cue at a time. Each cue has a life bar, a Dismiss button (Esc also works), and a visible quiet period afterwards. Below it, the transcript streams in, and each line notes what the pipeline decided about it.
- **What the pipeline did.** Latency by stage, model calls made versus the naive baselines, a decision log, and a check against my hand labels at the end of the call.

## Design choices

**1. Cheap first, model only when it's worth the wait.**
Hand-weighted rules run on every chunk, including interim ones, in well under a millisecond. When a rule is confident (for example "a lot more than we set aside", or a named competitor), the cue goes out immediately, often *before the prospect finishes the sentence*. The panel shows this as a negative "cue vs end of turn" time.
When the rules can only half-match, the model is asked, and only once the line is final, so each line costs at most one call rather than one per interim. Examples: "the numbers would need to work before finance signs", or "price isn't really the issue…" (a negation the rules can't resolve).

**2. Fast answer now, better answer if it's cheap.**
Price objections are high-value, so the template cue is shown at once and the model is asked for better wording in parallel. If the better wording arrives while the cue is still on screen, it replaces the text in place. If it doesn't arrive in time, nothing changes for the rep.

**3. Don't pay for a cue nobody will see.**
Before calling the model, the pipeline checks whether the cue gate would let the result through. If a cue is on screen, the quiet period is running, or the same kind of cue was shown in the last 30 s, the call is skipped. In the demo this skips one of four candidate calls.

**4. Every model call has a deadline.**
A 1.5 s timeout uses `AbortController`. On timeout, the pipeline falls back to the rule's template if the rule was at least moderately confident (≥ 0.5), and otherwise shows nothing. Answers that arrive more than 4 s after the line ended are dropped as stale, because advice about something said a while ago is noise. There is also a hard cap of 8 calls per replay, so a bug can't run up a bill.

**5. One quiet cue.**
- At most one cue is visible, and it disappears after 8 s.
- At least 10 s pass between cues, plus 2 s of quiet after a dismissal.
- The same kind of cue is not repeated within 30 s.
- "No next step" is the one high-priority cue. It can replace another cue, because the call is about to end.
- Cue text is short and imperative, and the label names the moment in plain words.

**6. Detection lives on the server, the UI only renders.**
The cue decision is made where the stream is, so the browser can't drift out of sync with it. The browser sends back only "dismiss". The same `Pipeline` class runs in Node (behind a WebSocket) and in the browser (for the hosted replay). There's one implementation, not two.

## What's measured (and what isn't)

| Stage | Measured how | Caveat |
|---|---|---|
| Rules check, per chunk | `performance.now()` around `detect()` | Microbenchmark on a tiny rule set |
| Model reply | Time from request to answer | **Simulated** with the mock (log-normal, median 650 ms). Real with an API key. |
| Chunk in → cue decided | Trigger chunk enters the pipeline → cue emitted | Includes the model call for slow cues |
| Server → browser | `Date.now()` sender vs receiver | Only meaningful on one machine (no clock sync). "No hop" in browser mode. |
| Received → on screen | Event received → two animation frames later | Rounds up to the next frame |
| Cue vs end of turn | Cue painted − final transcript received | Negative means the cue appeared before the speaker finished |

p50/p95 use nearest rank. With one scripted call, n is small, so p95 is basically the max. The UI says so.

**Model calls in one replay (mock):** 121 chunks, 19 final lines, **3 model calls**. Of those, one rewords a cue and one times out and falls back. One further call was skipped by the gate.

**Against my hand labels:** 6 labelled moments. 5 were cued, and 1 was held back on purpose (a second price concern about 12 s after the first). None were missed, and no cue fired on an unlabelled line. I wrote both the transcript and the rules, so this is a smoke test, not an accuracy number.

## Running it

```bash
npm install
npm run dev            # server on :8787 + UI on :5173 (WebSocket mode)
npm test               # unit tests: rules, timing, percentiles, one-cue invariant, timeout fallback
npm run replay         # headless replay in the terminal, prints every decision
npm run build:replay   # single self-contained HTML file in dist-replay/ (the hosted version)
```

**Using a real model (optional, off by default).** Set `ANTHROPIC_API_KEY` before `npm run dev` and the server calls Claude Haiku (`claude-haiku-5-5`; override with `LLM_MODEL`). Without a key, the mock is used and nothing is spent. With a key, one replay makes about three short calls, capped at 8.

**Seeded on purpose.** Speech timing (`seed: 7`) and mock latency (`seed: 135`) are deterministic. I picked the mock seed so a single replay shows both fast model answers and one timeout → fallback. The latency distribution is my guess, not a measurement.

All tunables are in [`src/core/config.ts`](src/core/config.ts).

## What I left out

- **Real audio and ASR.** Real interim transcripts get revised (words change, punctuation moves), and diarization makes mistakes. My simulated interims only ever grow. Handling revisions is the first thing I'd add: re-run the rules on the revised text, and retract a cue if its trigger disappears within a short grace window.
- **A trained classifier.** The fast path is regexes with hand-set weights. The next step would be a small model (for example a linear model over n-grams, or a distilled encoder) trained on labelled call snippets, with thresholds chosen from a precision/recall curve rather than by hand.
- **Real evaluation.** One script, labelled by its author, proves the plumbing works and nothing else.
- **Clock sync.** The server→browser number assumes both run on one machine.
- **Streaming model output and prompt caching.** Both would cut slow-path latency. I didn't add them because the mock wouldn't show the difference honestly.
- **Rep feedback.** Dismissals are logged but don't feed back into thresholds or per-rep tuning.
- **Auth, multi-call, persistence, deployment hardening.**

## Files

```
src/core/      pipeline shared by server and browser
  transcript.ts   the synthetic call + hand labels + mock answers
  timing.ts       word-rate speech timing, interim/final chunks
  fastPath.ts     rules, confidence bands, templates
  llm.ts          model interface, mock, Claude Haiku client, prompt
  pipeline.ts     stream → rules → slow path → cue gate → events
  stats.ts        p50/p95, counters
  score.ts        compare shown cues with hand labels
  config.ts       every threshold and timer
src/server/    WebSocket server, headless CLI replay
src/web/       React UI
test/          unit tests
```
