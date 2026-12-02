import { blocksOf, boundField, controlsOf, isDataBlock, openQuestions, viewsOf, type AppSpec, type Brief, type BriefActivity } from '@boglya/app-spec';

// No test runner import here: the Playwright suite of the web app uses it too.

/**
 * A Brief that passes the gate for any valid App Spec, for tests that are about something else: the six answers,
 * one activity per View (with the first thing a person can operate there as its target) and a decision for every
 * open question the Spec raises. The Spec needs one View with something to operate: a Block with `create` or
 * `quickAdd`, a Control, or a board. A Spec without `views` has that in its default Views.
 */
export function briefFor(input: unknown): Brief {
  const answer = (text: string) => ({ text, by: 'agent' as const });
  const brief: Brief = {
    mode: 'auto',
    answers: { people: answer('The members of the App.'), daily: answer('They keep the Records up to date.'), done: answer('Nothing is ever done.'), numbers: answer('None.'), sharing: answer('Everything is shared.'), elsewhere: answer('On a phone.') },
    activities: [],
  };
  try {
    const spec = input as AppSpec;
    viewsOf(spec).forEach((view, i) => {
      const activity: BriefActivity = { text: `Use ${view.label}`, view: view.key };
      const blocks = blocksOf(view, `/views/${i}`).map((b) => b.block);
      const adds = blocks.find((b) => isDataBlock(b) && (b.create || b.quickAdd)), board = blocks.find((b) => b.type === 'board');
      const control = controlsOf(view, `/views/${i}`).find((c) => boundField(c.control) !== undefined);
      if (adds && 'entity' in adds) activity.create = adds.entity;
      else if (control) activity.field = boundField(control.control);
      else if (board?.type === 'board') activity.field = board.groupBy;
      brief.activities.push(activity);
    });
    brief.decisions = [...new Set(openQuestions(spec, brief).map((q) => q.key))].map((question) => ({ question, answer: 'As built.', by: 'agent' as const }));
  } catch { /* Not a Spec: the validator rejects it before anyone reads the Brief. */ }
  if (!brief.activities.length) brief.activities.push({ text: 'Look at it', view: 'none' });
  return brief;
}
