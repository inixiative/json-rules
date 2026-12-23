import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import { orderByIssues, type Policy } from '../policy';

// A relation's row order, checked at every visit the node applies to on the parent's surface (a
// `where`'s rule: never this layer's own picks / omits).
export const validateOrderBy = (
  orderBy: unknown,
  above: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  if (orderBy === undefined) return;
  const seen = new Set<string>();
  for (const visit of visits)
    for (const issue of orderByIssues(orderBy, above, visit, `${position}.orderBy`)) {
      const key = `${issue.path}|${issue.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      errors.push(issue);
    }
};
