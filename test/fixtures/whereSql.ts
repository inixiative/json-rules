import type {
  Condition,
  FieldMapSet,
  LensNarrowing,
  LensWhereSql,
  RelationTable,
} from '../../index';
import { ArrayOperator, check, Operator, projectRows } from '../../index';

// The rows and rules both toWhereSql differential suites run: check() and the predicate a real
// database executes must return the same ids — NULL rows, a missing relation row and a dangling
// FK included. Each suite owns its DDL and its dialect; the matrix is shared.

export const whereSqlMaps: FieldMapSet['maps'] = {
  app: {
    models: {
      Shopper: {
        fields: {
          id: { kind: 'scalar', type: 'Int' },
          affiliation: { kind: 'scalar', type: 'String' },
          score: { kind: 'scalar', type: 'Int' },
          active: { kind: 'scalar', type: 'Boolean' },
          verifiedAt: { kind: 'scalar', type: 'DateTime' },
          formId: { kind: 'scalar', type: 'Int' },
          form: {
            kind: 'object',
            type: 'Form',
            relationName: 'ShopperForm',
            fromFields: ['formId'],
            toFields: ['id'],
          },
          affiliations: {
            kind: 'object',
            type: 'ShopperAffiliation',
            isList: true,
            relationName: 'ShopperAffiliations',
            fromFields: [],
            toFields: [],
          },
        },
      },
      // A soft-delete column the real table lacks, so a model default has a row to hide.
      ShopperAffiliation: {
        fields: {
          id: { kind: 'scalar', type: 'Int' },
          shopperId: { kind: 'scalar', type: 'Int' },
          affiliation: { kind: 'scalar', type: 'String' },
          endedAt: { kind: 'scalar', type: 'DateTime' },
          deletedAt: { kind: 'scalar', type: 'DateTime' },
          shopper: {
            kind: 'object',
            type: 'Shopper',
            relationName: 'ShopperAffiliations',
            fromFields: ['shopperId'],
            toFields: ['id'],
          },
        },
      },
      Form: {
        fields: {
          id: { kind: 'scalar', type: 'Int' },
          status: { kind: 'scalar', type: 'String' },
        },
      },
    },
  },
};

export const tricky = "O'Brien \\ x\\' %_";

export type Form = { id: number; status: string | null };
export const forms: Form[] = [
  { id: 1, status: 'open' },
  { id: 2, status: null },
  { id: 3, status: tricky },
];

export type Shopper = {
  id: number;
  affiliation: string | null;
  score: number | null;
  active: boolean | null;
  verifiedAt: Date | null;
  formId: number | null;
};
export const shoppers: Shopper[] = [
  {
    id: 1,
    affiliation: 'regular',
    score: 10,
    active: true,
    verifiedAt: new Date('2026-01-02T03:04:05Z'),
    formId: 1,
  },
  { id: 2, affiliation: 'prospect', score: 5, active: false, verifiedAt: null, formId: 2 },
  { id: 3, affiliation: null, score: null, active: null, verifiedAt: null, formId: null },
  {
    id: 4,
    affiliation: tricky,
    score: 0,
    active: true,
    verifiedAt: new Date('2026-02-03T04:05:06Z'),
    formId: 3,
  },
  { id: 5, affiliation: 'Regular', score: 7, active: null, verifiedAt: null, formId: 99 },
  {
    id: 6,
    affiliation: 'regular ',
    score: -1,
    active: false,
    verifiedAt: new Date('2026-03-04T05:06:07Z'),
    formId: 1,
  },
];

export type Affiliation = {
  id: number;
  shopperId: number;
  affiliation: string | null;
  endedAt: Date | null;
  deletedAt: Date | null;
};
// Shopper 1: a regular and a prospect row. 2: prospect only. 3: no rows. 4: an ended regular
// row. 5: a live regular row, soft-deleted. 6: a NULL affiliation and a live regular row. The
// last row points at no shopper.
export const affiliations: Affiliation[] = [
  { id: 1, shopperId: 1, affiliation: 'regular', endedAt: null, deletedAt: null },
  { id: 2, shopperId: 1, affiliation: 'prospect', endedAt: null, deletedAt: null },
  { id: 3, shopperId: 2, affiliation: 'prospect', endedAt: null, deletedAt: null },
  {
    id: 4,
    shopperId: 4,
    affiliation: 'regular',
    endedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
  },
  {
    id: 5,
    shopperId: 5,
    affiliation: 'regular',
    endedAt: null,
    deletedAt: new Date('2026-02-01T00:00:00Z'),
  },
  { id: 6, shopperId: 6, affiliation: null, endedAt: null, deletedAt: null },
  { id: 7, shopperId: 6, affiliation: 'regular', endedAt: null, deletedAt: null },
  { id: 8, shopperId: 99, affiliation: 'regular', endedAt: null, deletedAt: null },
];

/** Each row as check() reads it: the to-one relation nested, null when there is no row, and the
 *  to-many relation as its rows. */
export const asChecked = (u: Shopper) => ({
  ...u,
  form: forms.find((f) => f.id === u.formId) ?? null,
  affiliations: affiliations.filter((a) => a.shopperId === u.id),
});

export const whereSqlColumns = {
  id: 'u.id',
  affiliation: 'u.affiliation',
  score: 'u.score',
  active: 'u.active',
  verifiedAt: 'u.verified_at',
  formId: 'u.form_id',
  'form.id': 'f.id',
  'form.status': 'f.status',
  'affiliations.id': 'a.id',
  'affiliations.shopperId': 'a.shopper_id',
  'affiliations.affiliation': 'a.affiliation',
  'affiliations.endedAt': 'a.ended_at',
  'affiliations.deletedAt': 'a.deleted_at',
};

export const affiliationTable: RelationTable = {
  from: 'shopper_affiliations AS a',
  columns: {
    id: 'a.id',
    shopperId: 'a.shopper_id',
    affiliation: 'a.affiliation',
    endedAt: 'a.ended_at',
    deletedAt: 'a.deleted_at',
  },
};

export const formTable: RelationTable = {
  from: 'forms AS f',
  columns: {
    id: 'f.id',
    status: 'f.status',
  },
};

export const whereSqlTables: Record<string, RelationTable> = {
  affiliations: affiliationTable,
};

/** The same tables with the to-one `form` named too: each rule reads the form row in a subquery,
 *  with no join, and a missing or dangling form row reads as check() reads it. */
export const whereSqlToOneTables: Record<string, RelationTable> = {
  ...whereSqlTables,
  form: formTable,
};

export const eq = (field: string, value: unknown): Condition =>
  ({ field, operator: Operator.equals, value }) as Condition;

const overAffiliations = (arrayOperator: ArrayOperator, condition?: Condition): Condition =>
  ({ field: 'affiliations', arrayOperator, condition }) as Condition;

/** The regular condition the app reads: a live regular affiliation, or no affiliation rows. */
export const regularCondition: Condition = {
  any: [
    overAffiliations(ArrayOperator.any, {
      all: [eq('affiliation', 'regular'), { field: 'endedAt', operator: Operator.notExists }],
    }),
    overAffiliations(ArrayOperator.none, { field: 'affiliation', operator: Operator.exists }),
  ],
};

export const whereSqlRules: Record<string, Condition> = {
  'equals regular': eq('affiliation', 'regular'),
  'equals null': eq('affiliation', null),
  'equals number': eq('score', 5),
  'equals true': eq('active', true),
  'equals false': eq('active', false),
  'equals quote and backslash': eq('affiliation', tricky),
  'notEquals regular': { field: 'affiliation', operator: Operator.notEquals, value: 'regular' },
  'notEquals null': { field: 'affiliation', operator: Operator.notEquals, value: null },
  'notEquals number': { field: 'score', operator: Operator.notEquals, value: 5 },
  'notEquals true': { field: 'active', operator: Operator.notEquals, value: true },
  'notEquals quote and backslash': {
    field: 'affiliation',
    operator: Operator.notEquals,
    value: tricky,
  },
  'in strings': { field: 'affiliation', operator: Operator.in, value: ['regular', 'prospect'] },
  'in with null': { field: 'affiliation', operator: Operator.in, value: ['prospect', null] },
  'in only null': { field: 'affiliation', operator: Operator.in, value: [null] },
  'in empty': { field: 'affiliation', operator: Operator.in, value: [] },
  'in numbers': { field: 'score', operator: Operator.in, value: [0, 10, -1] },
  'in quote and backslash': { field: 'affiliation', operator: Operator.in, value: [tricky] },
  'notIn strings': {
    field: 'affiliation',
    operator: Operator.notIn,
    value: ['regular', 'prospect'],
  },
  'notIn with null': { field: 'affiliation', operator: Operator.notIn, value: ['prospect', null] },
  'notIn only null': { field: 'affiliation', operator: Operator.notIn, value: [null] },
  'notIn empty': { field: 'affiliation', operator: Operator.notIn, value: [] },
  'notIn numbers': { field: 'score', operator: Operator.notIn, value: [0, 10] },
  'in null operand': { field: 'affiliation', operator: Operator.in, value: null },
  'notIn null operand': { field: 'affiliation', operator: Operator.notIn, value: null },
  exists: { field: 'affiliation', operator: Operator.exists },
  notExists: { field: 'active', operator: Operator.notExists },
  'date exists': { field: 'verifiedAt', operator: Operator.exists },
  'date notExists': { field: 'verifiedAt', operator: Operator.notExists },
  'date equals null': eq('verifiedAt', null),
  'date notEquals null': { field: 'verifiedAt', operator: Operator.notEquals, value: null },
  'relation exists': { field: 'form', operator: Operator.exists },
  'relation notExists': { field: 'form', operator: Operator.notExists },
  'relation equals null': eq('form', null),
  'relation notEquals null': { field: 'form', operator: Operator.notEquals, value: null },
  'through a relation': { field: 'form.status', operator: Operator.equals, value: 'open' },
  'negated through a relation': {
    field: 'form.status',
    operator: Operator.notIn,
    value: ['open'],
  },
  'grouped all through a relation (positive)': {
    all: [
      { field: 'form', operator: Operator.exists },
      { field: 'form.status', operator: Operator.notEquals, value: tricky },
    ],
  },
  'grouped all through a relation (holds when absent)': {
    all: [
      { field: 'form.status', operator: Operator.notEquals, value: 'open' },
      { field: 'form.status', operator: Operator.notEquals, value: tricky },
    ],
  },
  'mixed all: root column beside grouped to-one arms': {
    all: [
      { field: 'active', operator: Operator.notEquals, value: false },
      { field: 'form', operator: Operator.exists },
      { field: 'form.status', operator: Operator.notEquals, value: tricky },
    ],
  },
  'any through a relation (multi-column, stays ungrouped)': {
    any: [
      { field: 'form.status', operator: Operator.equals, value: 'open' },
      { field: 'form.id', operator: Operator.equals, value: 2 },
    ],
  },
  all: {
    all: [
      { field: 'form', operator: Operator.exists },
      { field: 'affiliation', operator: Operator.notEquals, value: 'prospect' },
    ],
  },
  any: {
    any: [
      eq('active', true),
      { field: 'score', operator: Operator.in, value: [5] },
      { all: [{ field: 'form', operator: Operator.notExists }, true] },
    ],
  },
  'all empty': { all: [] },
  'any empty': { any: [] },
  false: false,
  'to-many: the regular condition': regularCondition,
  'to-many: any': overAffiliations(ArrayOperator.any, eq('affiliation', 'prospect')),
  'to-many: none': overAffiliations(ArrayOperator.none, eq('affiliation', 'prospect')),
  'to-many: all, a NULL row fails': overAffiliations(
    ArrayOperator.all,
    eq('affiliation', 'regular'),
  ),
  'to-many: all of a negation, a NULL row holds': overAffiliations(ArrayOperator.all, {
    field: 'affiliation',
    operator: Operator.notEquals,
    value: 'prospect',
  }),
  'to-many: empty': overAffiliations(ArrayOperator.empty),
  'to-many: notEmpty': overAffiliations(ArrayOperator.notEmpty),
  'to-many: any of an any': overAffiliations(ArrayOperator.any, {
    any: [eq('affiliation', 'prospect'), { field: 'endedAt', operator: Operator.exists }],
  }),
  'to-many: none of an empty any': overAffiliations(ArrayOperator.none, { any: [] }),
  'to-many: beside a column': {
    all: [
      overAffiliations(ArrayOperator.any, eq('affiliation', 'regular')),
      { field: 'active', operator: Operator.notEquals, value: false },
    ],
  },
};

/** The ids check() keeps for a rule, in id order. */
export const checkedIds = (rule: Condition): number[] =>
  shoppers.filter((u) => check(rule, asChecked(u)) === true).map((u) => u.id);

/** The ids a lens keeps, `check()` reading each relation's rows through its clamps. */
export const lensKeptIds = (lens: LensNarrowing): number[] =>
  projectRows(lens, shoppers.map(asChecked)).map((row) => row.id as number);

const notDeleted: Condition = { field: 'deletedAt', operator: Operator.notExists };
const softDelete = { app: { models: { ShopperAffiliation: { where: notDeleted } } } };
const base = { maps: whereSqlMaps, mapName: 'app', model: 'Shopper' };

/** The first narrowing: `affiliations` turned on, under the clamps `root` and `mapDefaults` set. */
const clamped = (
  root: LensNarrowing['root'] = {},
  mapDefaults?: LensNarrowing['mapDefaults'],
): LensNarrowing => ({
  parent: base,
  root: { relations: { affiliations: {} }, ...root },
  mapDefaults,
});
const endedHidden = {
  relations: { affiliations: { where: { field: 'endedAt', operator: Operator.notExists } } },
};
const noneRegular = overAffiliations(ArrayOperator.none, eq('affiliation', 'regular'));

/** Lenses whose `where`s read the to-many `affiliations`. A `where` reads through the clamps of the
 *  layers above its own, never its own layer's or a later one's. `root` is read from the root's
 *  where; `Shopper`, from the Shopper model default. With `darkerThan`, the lens may keep no parent
 *  that lens excludes. */
export const whereSqlLensCases: Record<
  string,
  { lens: LensNarrowing; read: 'root' | 'Shopper'; darkerThan?: LensNarrowing }
> = {
  'the regular condition, the model default a layer above: a soft-deleted row is invisible': {
    lens: { parent: clamped({}, softDelete), root: { where: regularCondition } },
    read: 'root',
  },
  'all, the path where a layer above': {
    lens: {
      parent: clamped(endedHidden),
      root: { where: overAffiliations(ArrayOperator.all, eq('affiliation', 'regular')) },
    },
    read: 'root',
  },
  'all, a NULL row hidden by the path where a layer above': {
    lens: {
      parent: clamped({
        relations: { affiliations: { where: { field: 'affiliation', operator: Operator.exists } } },
      }),
      root: { where: overAffiliations(ArrayOperator.all, eq('affiliation', 'regular')) },
    },
    read: 'root',
  },
  'empty, both clamps a layer above': {
    lens: {
      parent: clamped(endedHidden, softDelete),
      root: { where: overAffiliations(ArrayOperator.empty) },
    },
    read: 'root',
  },
  'none, the model default a layer above: a soft-deleted row is invisible': {
    lens: { parent: clamped({}, softDelete), root: { where: noneRegular } },
    read: 'root',
  },
  'none, the model default in the same layer: a soft-deleted row is visible': {
    lens: clamped({ where: noneRegular }, softDelete),
    read: 'root',
  },
  'none, the model default a layer below: it adds no parent the none excluded': {
    lens: { parent: clamped({ where: noneRegular }), mapDefaults: softDelete },
    read: 'root',
    darkerThan: clamped({ where: noneRegular }),
  },
  'a Shopper model default reading the relation, its clamp a layer above': {
    lens: {
      parent: clamped({}, softDelete),
      mapDefaults: {
        app: {
          models: {
            Shopper: { where: overAffiliations(ArrayOperator.any, eq('affiliation', 'regular')) },
          },
        },
      },
    },
    read: 'Shopper',
  },
};

const liveRegular: Condition = {
  all: [eq('affiliation', 'regular'), { field: 'endedAt', operator: Operator.notExists }],
};

/** Lenses whose root `where` reads `affiliations` on the caller's join (omitted from `tables`),
 *  every clamp on it a layer above the `where`: the join keeps the parents check() keeps, `kept`. */
export const whereSqlJoinCases: Record<string, { lens: LensNarrowing; kept: number[] }> = {
  'notEmpty: a live regular row, the relation where and the soft delete a layer above': {
    lens: {
      parent: clamped({ relations: { affiliations: { where: liveRegular } } }, softDelete),
      root: { where: overAffiliations(ArrayOperator.notEmpty) },
    },
    kept: [1, 6],
  },
  'any of a negation, the soft delete a layer above': {
    lens: {
      parent: clamped({}, softDelete),
      root: {
        where: overAffiliations(ArrayOperator.any, {
          field: 'endedAt',
          operator: Operator.notExists,
        }),
      },
    },
    kept: [1, 2, 6],
  },
  'any beside a negated column, the ended rows hidden a layer above': {
    lens: {
      parent: clamped(endedHidden),
      root: {
        where: {
          all: [
            overAffiliations(ArrayOperator.any, eq('affiliation', 'regular')),
            { field: 'active', operator: Operator.notEquals, value: false },
          ],
        },
      },
    },
    kept: [1, 5],
  },
};

/** The parents a lens keeps on the caller's join: `affiliations` LEFT JOINed ON its key, its path
 *  where and its model's default, the root where read on the joined rows. A joined to-many relation
 *  fans the parents out, so DISTINCT. */
export const joinedQuery = ({ root, relations, mapDefaults }: LensWhereSql): string => {
  const on = [
    'a.shopper_id = u.id',
    relations.affiliations,
    mapDefaults.app?.models.ShopperAffiliation,
  ].filter((part) => part !== undefined);
  return `SELECT DISTINCT u.id FROM shoppers u LEFT JOIN shopper_affiliations a ON ${on.join(' AND ')} WHERE ${root ?? 'TRUE'} ORDER BY u.id`;
};

/** The columns and tables the lens cases read: paths from the root, and the Shopper default's. */
export const whereSqlLensColumns = {
  ...whereSqlColumns,
  'Shopper.id': 'u.id',
  'Shopper.affiliations.shopperId': 'a.shopper_id',
  'Shopper.affiliations.affiliation': 'a.affiliation',
  'Shopper.affiliations.deletedAt': 'a.deleted_at',
  'ShopperAffiliation.deletedAt': 'a.deleted_at',
};
export const whereSqlLensTables: Record<string, RelationTable> = {
  ...whereSqlTables,
  'Shopper.affiliations': affiliationTable,
};

/** Lenses whose root `where` reads the to-one `form` with an open-form clamp a layer above:
 *  read in a subquery (`whereSqlToOneLensTables`), a row the clamp hides fails every test,
 *  `notExists` and `equals null` included, as check() reads it. */
const openFormsShown: LensNarrowing = {
  parent: base,
  root: { relations: { form: { where: eq('status', 'open') } } },
};
const underOpenForms = (where: Condition): LensNarrowing => ({
  parent: openFormsShown,
  root: { where },
});
export const whereSqlToOneLensCases: Record<string, LensNarrowing> = {
  'form exists, the open-form clamp a layer above': underOpenForms({
    field: 'form',
    operator: Operator.exists,
  }),
  'form notExists, the open-form clamp a layer above': underOpenForms({
    field: 'form',
    operator: Operator.notExists,
  }),
  'form equals null, the open-form clamp a layer above': underOpenForms(eq('form', null)),
  'form notEquals null, the open-form clamp a layer above': underOpenForms({
    field: 'form',
    operator: Operator.notEquals,
    value: null,
  }),
  'form.status notEquals, the open-form clamp a layer above': underOpenForms({
    field: 'form.status',
    operator: Operator.notEquals,
    value: tricky,
  }),
  'grouped all through form (positive), the open-form clamp a layer above': underOpenForms({
    all: [
      { field: 'form', operator: Operator.exists },
      { field: 'form.status', operator: Operator.notEquals, value: tricky },
    ],
  }),
  'grouped all through form (holds when absent), the open-form clamp a layer above': underOpenForms(
    {
      all: [
        { field: 'form.status', operator: Operator.notEquals, value: tricky },
        { field: 'form.id', operator: Operator.notIn, value: [2] },
      ],
    },
  ),
};
export const whereSqlToOneLensTables: Record<string, RelationTable> = {
  ...whereSqlLensTables,
  form: formTable,
};
