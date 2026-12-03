import type { Line } from './types.js';

/**
 * SYNTHETIC SALES CALL — written by hand for this prototype.
 * No real people, customers, recordings or calls. Company and product names are invented.
 *
 * Rep: Jordan, account exec at "Tidewater" (a made-up field-service scheduling tool).
 * Prospect: Dana, ops director at "Harbor & Pine" (a made-up logistics company).
 * "Kestrel" is a made-up competitor.
 *
 * `label` = the cue a good coach would raise on that line (for scoring only).
 * `mock`  = what the mock LLM answers if the slow path asks about that line.
 */
export const TRANSCRIPT_TITLE = 'Synthetic discovery call (fictional)';

export const TRANSCRIPT: Line[] = [
  { id: 'L01', speaker: 'rep', text: "Hi Dana, thanks for making time. I know you've only got thirty minutes." },
  { id: 'L02', speaker: 'prospect', text: 'Sure, sounds good.' },
  {
    id: 'L03',
    speaker: 'rep',
    text: 'Last time you said your techs lose about an hour a day to rescheduling. Still the main pain?',
  },
  {
    id: 'L04',
    speaker: 'prospect',
    text: 'Yeah, that and nobody trusts the spreadsheet. Half the team keeps their own copy.',
  },
  {
    id: 'L05',
    speaker: 'rep',
    text: 'Tidewater builds the day from live job status, and techs see changes on their phone right away.',
  },
  {
    id: 'L06',
    speaker: 'prospect',
    text: "That's nice. We're also talking to Kestrel, and they showed us something similar last week.",
    label: 'competitor',
  },
  { id: 'L07', speaker: 'rep', text: 'Makes sense. What stood out in their demo?' },
  {
    id: 'L08',
    speaker: 'prospect',
    text: "Mostly reporting. Honestly, I'd have to see how any of this fits with what we already run.",
    label: 'hidden_objection',
    mock: { moment: 'hidden_objection', cue: 'Ask what they run today and who owns it' },
  },
  { id: 'L09', speaker: 'rep', text: 'Fair. Let me cover pricing quickly. It is per technician, and the pricing page lists the tiers.' },
  {
    id: 'L10',
    speaker: 'prospect',
    text: "Hmm. For forty techs that's a lot more than we set aside this year.",
    label: 'price_objection',
    mock: { moment: 'price_objection', cue: 'Ask what one saved hour per tech is worth' },
  },
  { id: 'L11', speaker: 'rep', text: 'I hear you. What was the budget meant to cover?' },
  {
    id: 'L12',
    speaker: 'prospect',
    text: 'Just scheduling. The numbers would need to work before finance signs anything.',
    label: 'price_objection',
    mock: { moment: 'price_objection', cue: 'Offer to build the ROI case for finance' },
  },
  { id: 'L13', speaker: 'rep', text: 'A lot of teams start with one region to prove the savings first.' },
  {
    id: 'L14',
    speaker: 'prospect',
    text: "Price isn't really the issue if it saves the hour. I just don't want another tool nobody uses.",
    label: 'hidden_objection',
    mock: { moment: 'hidden_objection', cue: 'Ask who would champion the rollout' },
  },
  { id: 'L15', speaker: 'rep', text: 'That is the right worry. We do onsite onboarding for the first two weeks.' },
  { id: 'L16', speaker: 'prospect', text: 'Okay, that helps. This was useful.' },
  { id: 'L17', speaker: 'rep', text: 'Great. Anything else you want to see before we wrap up?', label: 'next_step_missing' },
  { id: 'L18', speaker: 'prospect', text: 'No, I think that covers it. Thanks for your time.' },
  { id: 'L19', speaker: 'rep', text: 'Thanks Dana, talk soon.' },
];
