import type { Condition } from '../types';

export type KeyCache = WeakMap<object, string | null>;

export type SimplifyContext = {
  keyCache: KeyCache;
  all: (arms: Condition[]) => Condition;
  any: (arms: Condition[]) => Condition;
};

export type ArmEdits = {
  drop: Set<number>;
  replace: Map<number, Condition[]>;
};

export const emptyArmEdits = (): ArmEdits => ({ drop: new Set(), replace: new Map() });

export const collapseGroup = (
  indices: readonly number[],
  replacement: Condition | Condition[],
  edits: ArmEdits,
): void => {
  edits.replace.set(indices[0], Array.isArray(replacement) ? replacement : [replacement]);
  for (let i = 1; i < indices.length; i++) edits.drop.add(indices[i]);
};

export const applyArmEdits = (arms: Condition[], edits: ArmEdits): Condition[] => {
  if (edits.drop.size === 0 && edits.replace.size === 0) return arms;
  return arms.flatMap((arm, index) => {
    if (edits.drop.has(index)) return [];
    return edits.replace.get(index) ?? [arm];
  });
};

export const groupArms = <T extends { bucket: string }>(
  arms: readonly Condition[],
  extract: (arm: Condition) => T | null,
): Map<string, { indices: number[]; items: T[] }> => {
  const groups = new Map<string, { indices: number[]; items: T[] }>();
  for (let i = 0; i < arms.length; i++) {
    const item = extract(arms[i]);
    if (!item) continue;
    const group = groups.get(item.bucket) ?? { indices: [], items: [] };
    group.indices.push(i);
    group.items.push(item);
    groups.set(item.bucket, group);
  }
  return groups;
};
