/** What a rule's Json column holds in every row the rule reads, as `typeJsonRules` found it. No mark:
 *  not known. */
const HOLDS = Symbol('holds');
type Marked = { [HOLDS]?: 'list' | 'value' };

export const markJsonRule = <R extends object>(rule: R, holds: 'list' | 'value'): R => ({
  ...rule,
  [HOLDS]: holds,
});

export const readsKnownType = (rule: object): boolean => (rule as Marked)[HOLDS] !== undefined;

export const readsList = (rule: object): boolean => (rule as Marked)[HOLDS] === 'list';
