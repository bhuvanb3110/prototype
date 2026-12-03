// Headless replay: runs the pipeline once and prints what happened. Handy for tuning rules.
//   npm run replay                 (mock model, 1x)
//   npm run replay -- --speed 4    (faster; mock latency is scaled down to match)
import { DEFAULT_CONFIG } from '../core/config.js';
import { AnthropicLlm, DEFAULT_MOCK, MockLlm } from '../core/llm.js';
import { Pipeline } from '../core/pipeline.js';
import { score } from '../core/score.js';
import { TRANSCRIPT } from '../core/transcript.js';
import type { PipelineEvent, StatsSnapshot } from '../core/types.js';

const speed = Number(process.argv[process.argv.indexOf('--speed') + 1]) || 1;
const key = process.env.ANTHROPIC_API_KEY;
const llm = key ? new AnthropicLlm(key) : new MockLlm({ ...DEFAULT_MOCK, latencyScale: 1 / speed });

const shown: { lineId: string; moment: any }[] = [];
const suppressed: any[] = [];
let stats: StatsSnapshot | null = null;
const t0 = performance.now();
const ts = () => `${((performance.now() - t0) / 1000).toFixed(1).padStart(5)}s`;

const p = new Pipeline({
  llm,
  mode: 'server',
  speed,
  config: speed > 1 ? { llmTimeoutMs: DEFAULT_CONFIG.llmTimeoutMs / speed } : {},
  emit: (e: PipelineEvent) => {
    switch (e.kind) {
      case 'chunk':
        if (e.chunk.isFinal) console.log(`${ts()}  ${e.chunk.lineId} ${e.chunk.speaker.padEnd(8)} ${e.chunk.text}`);
        break;
      case 'cue':
        if (e.action === 'clear') console.log(`${ts()}      ✕ cue ${e.cueId} ${e.why}`);
        else {
          console.log(`${ts()}      ▶ cue ${e.action} [${e.cue.source}] ${e.cue.moment}: ${e.cue.text}`);
          if (e.action === 'show') shown.push(e.cue);
        }
        break;
      case 'suppressed':
        suppressed.push(e);
        console.log(`${ts()}      · held back ${e.moment} on ${e.lineId} (${e.reason})`);
        break;
      case 'llm':
        console.log(`${ts()}      ~ model ${e.purpose} ${e.lineId} ${e.status}${e.ms ? ` ${e.ms}ms` : ''}${e.reason ? ` (${e.reason})` : ''}${e.answer ? ` → ${e.answer}` : ''}`);
        break;
      case 'stats':
        stats = e.stats;
        break;
      case 'end': {
        const s = score(TRANSCRIPT, { shown, suppressed });
        console.log('\n--- summary ---');
        console.log(JSON.stringify(stats, null, 1));
        console.log(JSON.stringify(s, null, 1));
        setTimeout(() => process.exit(0), 50);
      }
    }
  },
});
console.log(`model: ${llm.name}, speed ${speed}x\n`);
p.start();
