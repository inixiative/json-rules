import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer } from './types.ts';

/** Adds each refusal no issue names yet: an ancestor's, or one only the runtime finds. */
export const reportRefusals = (layer: CheckedLayer): void => {
  for (const refusal of layer.refusals)
    if (!layer.errors.some(({ message }) => refusal.message.includes(message)))
      reportIssue(layer, '', refusal);
};
