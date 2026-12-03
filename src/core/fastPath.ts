import type { Detection, Moment, Speaker } from './types.js';

/**
 * Fast path: hand-written rules with weights. Runs on every chunk (interim and final) in well
 * under a millisecond, so it can fire while the prospect is still talking.
 *
 * Confidence bands (see config.ts):
 *   >= cueAt        → show a template cue right away, no model call
 *   >= askModelAt   → ambiguous: wait for the final text, then ask the slow path
 *   below           → ignore
 */

interface Rule {
  moment: Moment;
  speakers: Speaker[];
  pattern: RegExp;
  weight: number;
  name: string;
}

const PROSPECT: Speaker[] = ['prospect'];
const ANYONE: Speaker[] = ['prospect', 'rep'];

export const KNOWN_COMPETITORS = ['kestrel'];

const RULES: Rule[] = [
  // Price objection
  { moment: 'price_objection', speakers: PROSPECT, weight: 0.9, name: 'price:strong',
    pattern: /\b(too expensive|(a lot |way )?more than we (budgeted|set aside|planned)|over (our )?budget|can'?t afford|out of (our )?budget)\b/i },
  { moment: 'price_objection', speakers: PROSPECT, weight: 0.55, name: 'price:weak',
    pattern: /\b(price|pricing|cost|budget|numbers|finance|expensive|afford)\b/i },

  // Competitor mention
  { moment: 'competitor', speakers: PROSPECT, weight: 0.9, name: 'competitor:named',
    pattern: new RegExp(`\\b(${KNOWN_COMPETITORS.join('|')})\\b`, 'i') },
  { moment: 'competitor', speakers: PROSPECT, weight: 0.55, name: 'competitor:generic',
    pattern: /\b(also (talking to|looking at|evaluating)|other vendors?|compared to)\b/i },

  // Hidden objection / hesitation. Always ambiguous on rules alone, so capped below cueAt.
  { moment: 'hidden_objection', speakers: PROSPECT, weight: 0.55, name: 'hesitation',
    pattern: /\b(have to see|not sure|fits? with what we|another tool|nobody (uses|would use)|we'?ll see|need to think)\b/i },
];

/** "price isn't really the issue" — a price word next to a negation means the rule can't decide. */
const NEGATION = /\b(isn'?t|not|no|never)\b(\s+\w+){0,3}\s+(the\s+)?(issue|problem|concern|worry)\b/i;

const WRAP_UP = /\b(wrap( it)? up|anything else|thanks for your time|that covers it|talk soon)\b/i;
const NEXT_STEP = /\b(next (week|step|call|meeting)|calendar|invite|follow[- ]?up|set up (a|another) (call|time)|book (a|some) time|(mon|tues|wednes|thurs|fri)day)\b/i;

export interface FastPathState {
  nextStepSeen: boolean;
}

export function newFastPathState(): FastPathState {
  return { nextStepSeen: false };
}

/** Pure function of the text so far + small call state. Returns at most one detection per moment. */
export function detect(text: string, speaker: Speaker, state: FastPathState): Detection[] {
  const best = new Map<Moment, Detection>();

  for (const rule of RULES) {
    if (!rule.speakers.includes(speaker)) continue;
    const m = text.match(rule.pattern);
    if (!m) continue;
    const prev = best.get(rule.moment);
    if (!prev || rule.weight > prev.confidence) {
      best.set(rule.moment, { moment: rule.moment, confidence: rule.weight, matched: [rule.name, m[0]] });
    }
  }

  const price = best.get('price_objection');
  if (price && NEGATION.test(text)) {
    price.confidence = Math.min(price.confidence, 0.45);
    price.matched.push('negated');
  }

  // Missing next step: the call is wrapping up and nobody has proposed a concrete follow-up.
  if (NEXT_STEP.test(text)) state.nextStepSeen = true;
  if (!state.nextStepSeen && WRAP_UP.test(text) && ANYONE.includes(speaker)) {
    best.set('next_step_missing', { moment: 'next_step_missing', confidence: 0.85, matched: ['wrap-up, no next step'] });
  }

  return [...best.values()];
}

/** Template cues used by the fast path and as the fallback when the model is slow. */
export const TEMPLATES: Record<Moment, string> = {
  price_objection: 'Ask what the budget needs to cover',
  competitor: 'Ask what stood out to them',
  hidden_objection: "Ask what's worrying them",
  next_step_missing: 'Propose a date for the next call',
};
