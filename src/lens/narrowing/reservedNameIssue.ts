import { labelColumn, type PathlessIssue } from '../policy';
import type { SourceSpec } from '../types.ts';

// The sql compile aliases each axis '__group_i' and a dotted label '__label': a source selecting a
// column of that name would overwrite it in the flat rows.
const RESERVED = /^__(group(_\d+)?|label)$/;

/** Why a grouped or path-labeled source can't offer a column: it, or the column that labels it, has
 *  a name the compile gives an alias. */
export const reservedNameIssue = (
  field: string,
  { label, groupBy }: SourceSpec,
): PathlessIssue | null => {
  const sibling = label === undefined ? null : labelColumn(label);
  const isPathLabeled = label !== undefined && sibling === null;
  if (groupBy === undefined && !isPathLabeled) return null;
  if (!RESERVED.test(field) && (sibling === null || !RESERVED.test(sibling))) return null;
  return {
    code: 'invalid_source',
    message: `'__group*' / '__label' names are reserved on grouped or path-labeled sources (sql column aliases)`,
  };
};
