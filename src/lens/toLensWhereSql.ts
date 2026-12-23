import { own, ownEntry } from '@inixiative/field-map';
import type { MapVisit } from '../fieldMap/walk';
import { ArrayOperator } from '../operator';
import { canonicalPath, formatPathSegments } from '../scope';
import {
  type RelationClamps,
  type RelationTable,
  type WhereSqlOptions,
  whereSql,
} from '../toSql/whereSql.ts';
import {
  hiddenRelationPrefix,
  type Policy,
  relationHops,
  resolvePolicy,
  resolveVisit,
  shownVisits,
  type VisitClamp,
  type VisitEffect,
} from './policy';
import type { Lens, LensNarrowing } from './types.ts';

export type LensWhereSqlOptions = {
  /** Field path → the caller's SQL for that column, used as written. A path `where` reads
   *  `'name'` at the root and `'<relation path>.<field>'` below it, a relation with a dot in its
   *  name in brackets (`'["crm:Event.payload"].kind'`); a model default reads `'<Model>.<field>'`. */
  columns: Record<string, string>;
  /** Relation path → the table and columns for a relation read in an uncorrelated subquery, as
   *  `toWhereSql` reads it: by its path from the lens model in a path `where`, `'<Model>.<relation>'`
   *  in a model default. Any relation absent from `tables` is read on the caller's join (whose ON
   *  carries its clamps; a joined to-many relation is vetted at the root only). */
  tables?: Record<string, RelationTable>;
};

/** A lens's `where`s as SQL, each where the lens wrote it. */
export type LensWhereSql = {
  /** The root path's `where`s, null when it has none. */
  root: string | null;
  /** Each relation path's own `where`s, keyed by the path. */
  relations: Record<string, string>;
  /** Each model default's `where`s (`mapDefaults[map].models[model].where`), keyed the same way:
   *  one predicate per model however many paths reach it. */
  mapDefaults: Record<string, { models: Record<string, string> }>;
};

/** Every clamp on a relation's rows, read from a visit, from every layer: the relation path's own
 *  `where`s, then its model's default. Null when the path reaches no relation. */
const relationClampsAt = (
  policy: Policy,
  from: MapVisit,
  relationPath: string,
): { end: MapVisit; clamps: VisitClamp[] } | null => {
  const { end } = relationHops(policy.lens.maps, from, relationPath);
  if (!end) return null;
  const { path, modelDefault } = clampsByPlace(resolveVisit(policy, end));
  return { end, clamps: [...path, ...modelDefault] };
};

/** A visit's clamps by where `toLensWhereSql` reports them: its path's own, and its model's default. */
const clampsByPlace = ({
  clamps,
}: VisitEffect): { path: VisitClamp[]; modelDefault: VisitClamp[] } => ({
  path: clamps.filter(({ isModelDefault }) => !isModelDefault),
  modelDefault: clamps.filter(({ isModelDefault }) => isModelDefault),
});

/** The clamps a relation's rows carry in a subquery for a `where` written in layer `layerIndex`, read from a
 *  visit: the relation path's own `where`s and its model's default written in the layers above —
 *  what `check()` reads that `where` through. A layer's clamps narrow the layers after it, never
 *  its own conditions. Each clamp reads its own relations through the layers above its own layer. */
const clampsFrom =
  (policy: Policy, from: MapVisit, layerIndex: number): RelationClamps =>
  (relationPath) => {
    const relation = relationClampsAt(policy, from, relationPath);
    if (!relation) return [];
    return relation.clamps
      .filter((clamp) => clamp.layerIndex < layerIndex)
      .map((clamp) => ({
        where: clamp.where,
        clamps: clampsFrom(policy, relation.end, clamp.layerIndex),
      }));
  };

type WhereKind = 'root' | 'relation' | 'default';

/**
 * A visit's `where`s as one predicate, each reading relations at its own layer:
 * - Subqueries (`tables` entry present): receive `clampsFrom` for the layers above its own, so hidden
 *   relations are allowed (their clamps travel inside the subquery).
 * - Joined reads (absent from `tables`): `vetJoined` refuses any hidden hop (a joined read has no
 *   path to report a hidden hop's clamps at), and for a joined to-many relation enforces the root
 *   join invariants (root only, every ON clamp in a layer above its own, one alias per model default, at most
 *   one `any` per joined relation).
 */
const layeredSql = (
  wheres: VisitClamp[],
  options: WhereSqlOptions,
  prefix: string,
  policy: Policy,
  at: MapVisit,
  kind: WhereKind,
): string => {
  const readWithAny = new Set<string>();
  /** Each model with a default the ON carries, by map and model → the joined path that reads it. */
  const defaultJoinedAt = new Map<string, string>();
  const parts = wheres.map(({ where, layerIndex }) =>
    whereSql(where, options, prefix, {
      clamps: clampsFrom(policy, at, layerIndex),
      vetJoined: (path, read) => {
        const relationPath = canonicalPath(path);
        const tableKey = canonicalPath(`${prefix}${path}`);
        const hidden = hiddenRelationPrefix(policy, at, relationPath);
        if (hidden !== null) {
          const place = at.relPath.length ? `'${formatPathSegments(at.relPath)}'` : 'the root';
          throw new Error(
            `toLensWhereSql: '${relationPath}' at ${place} crosses '${hidden}', a relation the lens hides — a hop's clamps are reported at its own path, so a joined read may only cross hops the lens shows, or name '${tableKey}' in \`tables\` for a subquery`,
          );
        }
        if (read === 'field') return;
        if (kind === 'relation') {
          throw new Error(
            `toLensWhereSql: the where at '${formatPathSegments(at.relPath)}' reads the to-many relation '${relationPath}' on the caller's join — it sits in that relation's join ON, ahead of the joins below it; only the root's where reads a joined to-many relation, or name '${tableKey}' in \`tables\` for a subquery`,
          );
        }
        if (kind === 'default')
          throw new Error(
            `toLensWhereSql: the default where of ${at.modelName} reads the to-many relation '${relationPath}' on the caller's join — it compiles once for every path that reaches ${at.modelName}, and the join exists only where the lens shows the relation; name '${tableKey}' in \`tables\` for a subquery`,
          );
        const relation = relationClampsAt(policy, at, relationPath);
        if (!relation) throw new Error(`toLensWhereSql: '${relationPath}' reaches no relation`);
        const { end, clamps } = relation;
        const late = clamps.find((clamp) => clamp.layerIndex >= layerIndex);
        if (late)
          throw new Error(
            `toLensWhereSql: the root where of layer ${layerIndex + 1} reads '${relationPath}' on the caller's join, whose ON carries a clamp of layer ${late.layerIndex + 1} (${late.isModelDefault ? `${end.modelName}'s default where` : 'its where'}) — check() reads a where through the clamps of the layers above its own only. Move that clamp into a narrowing above layer ${layerIndex + 1}, or name '${relationPath}' in \`tables\` for a subquery`,
          );
        if (clamps.some((clamp) => clamp.isModelDefault)) {
          const model = `${end.mapName}.${end.modelName}`;
          const seen = defaultJoinedAt.get(model);
          const other =
            end.mapName === at.mapName && end.modelName === at.modelName
              ? `the root is a ${end.modelName} too`
              : seen !== undefined && seen !== relationPath
                ? `the root where also reads '${seen}', which reaches ${end.modelName} too`
                : null;
          if (other !== null)
            throw new Error(
              `toLensWhereSql: the root where reads '${relationPath}' on the caller's join, and ${end.modelName} has a default where, but ${other} — mapDefaults holds one predicate per model, which reads one table alias, and two aliases need it. Name '${relationPath}' in \`tables\` for a subquery`,
            );
          defaultJoinedAt.set(model, relationPath);
        }
        if (read !== ArrayOperator.any) return;
        if (readWithAny.has(relationPath))
          throw new Error(
            `toLensWhereSql: the root reads '${relationPath}' with two any rules — on the caller's join one joined row stands for the relation, so both conditions would have to hold on the same row, where check() lets each find its own. Write one any whose condition says which row, or name '${relationPath}' in \`tables\` for a subquery`,
          );
        readWithAny.add(relationPath);
      },
    }),
  );
  return parts.length === 1 ? parts[0] : `(${parts.join(' AND ')})`;
};

/**
 * A lens's row filters as SQL predicates in the engine's `jsonRules.sql.dialect` (see `toWhereSql`),
 * mirroring the lens: the root's `where`s under `root`, each relation path's under `relations`,
 * and each model default's under `mapDefaults` — each as its layer wrote it, so a parent's clamp
 * on a joined hop is reported at that hop's path, never inside what a later layer wrote through
 * it. A relation named in `tables` is read in an uncorrelated subquery carrying its clamps from
 * layers above (so a `where` may cross a hidden relation named in `tables`); any relation absent
 * from `tables` is read on the caller's join (`columns`).
 */
export const toLensWhereSql = (
  lens: Lens | LensNarrowing,
  { columns, tables }: LensWhereSqlOptions,
): LensWhereSql => {
  const policy = resolvePolicy(lens);
  const out: LensWhereSql = { root: null, relations: {}, mapDefaults: {} };
  for (const { at, effect } of shownVisits(policy)) {
    const clamps = clampsByPlace(effect);
    const options: WhereSqlOptions = {
      columns,
      tables,
      map: policy.lens,
      mapName: at.mapName,
      model: at.modelName,
    };
    if (clamps.path.length) {
      const prefix = formatPathSegments(at.relPath);
      const sql = layeredSql(
        clamps.path,
        options,
        prefix ? `${prefix}.` : '',
        policy,
        at,
        prefix ? 'relation' : 'root',
      );
      if (prefix) out.relations[prefix] = sql;
      else out.root = sql;
    }
    if (clamps.modelDefault.length) {
      const byMap = ownEntry(
        out.mapDefaults,
        at.mapName,
        (): LensWhereSql['mapDefaults'][string] => ({ models: {} }),
      );
      const sql = layeredSql(
        clamps.modelDefault,
        options,
        `${at.modelName}.`,
        policy,
        at,
        'default',
      );
      const known = own(byMap.models, at.modelName);
      // A subquery carries the clamps of the path it is reached on: one predicate serves them all
      // only when they agree.
      if (known !== undefined && known !== sql)
        throw new Error(
          `toLensWhereSql: the default where of ${at.modelName} reads a relation whose clamps differ between the paths that reach ${at.modelName} — a model default compiles to one predicate for every path`,
        );
      byMap.models[at.modelName] = sql;
    }
  }
  return out;
};
