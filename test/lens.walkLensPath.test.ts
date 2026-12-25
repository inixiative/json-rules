import { describe, expect, test } from 'bun:test';
import { isMatchNothing, toManyHop, toSourceQueries, validateNarrowing } from '../index';
import type { FieldMapSet } from '../src/fieldMap/types';
import type { Lens, LensNarrowing } from '../src/lens/types';
import { validateRuleInLens } from '../src/lens/validateRuleInLens';
import { walkLensPath } from '../src/lens/walkLensPath';
import { Operator } from '../src/operator';
import type { Condition } from '../src/types';

const maps: FieldMapSet['maps'] = {
  app: {
    models: {
      User: {
        fields: {
          name: { kind: 'scalar', type: 'String' },
          meta: { kind: 'scalar', type: 'Json' },
          tags: { kind: 'scalar', type: 'String', isList: true },
          posts: {
            kind: 'object',
            type: 'Post',
            isList: true,
            relationName: 'UserPosts',
            fromFields: [],
            toFields: [],
          },
          org: {
            kind: 'bridge',
            type: 'crm:Org',
            relationName: 'UserOrg',
            fromFields: [],
            toFields: [],
          },
        },
      },
      Post: {
        fields: {
          title: { kind: 'scalar', type: 'String' },
          author: {
            kind: 'object',
            type: 'User',
            relationName: 'PostAuthor',
            fromFields: [],
            toFields: [],
          },
        },
      },
    },
  },
  crm: {
    models: {
      Org: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          label: { kind: 'scalar', type: 'String' },
        },
      },
    },
  },
};

const bare: Lens = { maps, mapName: 'app', model: 'User' };

const turnedOn: LensNarrowing = {
  parent: bare,
  root: { relations: { posts: { relations: { author: {} } }, org: {} } },
};

const narrowed: LensNarrowing = {
  parent: bare,
  root: { picks: ['name'], relations: { posts: { picks: ['title'] } } },
};

describe('walkLensPath — one dotted path through the lens, verified hop by hop', () => {
  test('a scalar, a relation terminal, and a bridge into another map all resolve with their hops', () => {
    const scalar = walkLensPath(turnedOn, 'posts.title');
    expect(scalar.outcome).toBe('resolved');
    if (scalar.outcome !== 'resolved') return;
    expect(scalar.hops.map((hop) => [hop.field, hop.model, hop.relPath])).toEqual([
      ['posts', 'User', []],
      ['title', 'Post', ['posts']],
    ]);
    expect(scalar.terminal.entry.kind).toBe('scalar');

    const relation = walkLensPath(turnedOn, 'posts.author');
    expect(relation.outcome).toBe('resolved');
    if (relation.outcome === 'resolved') expect(relation.terminal.entry.kind).toBe('object');

    const bridged = walkLensPath(turnedOn, 'org.label');
    expect(bridged.outcome).toBe('resolved');
    if (bridged.outcome === 'resolved') expect(bridged.terminal.mapName).toBe('crm');
  });

  test('a path below a Json column resolves at the column and carries the remainder', () => {
    const below = walkLensPath(bare, 'meta.settings.theme');
    expect(below.outcome).toBe('resolved');
    if (below.outcome !== 'resolved') return;
    expect(below.terminal.field).toBe('meta');
    expect(below.jsonSubPath).toEqual(['settings', 'theme']);
  });

  test('missing is a column the model lacks, pastScalar a segment after a scalar — each with the index', () => {
    expect(walkLensPath(turnedOn, 'posts.nope')).toMatchObject({ outcome: 'missing', index: 1 });
    expect(walkLensPath(bare, 'name.length')).toMatchObject({ outcome: 'pastScalar', index: 0 });
    expect(walkLensPath(turnedOn, 'posts.title.length')).toMatchObject({
      outcome: 'pastScalar',
      index: 1,
    });
  });

  test('hidden is a column the model has but the narrowing does not expose at that visit', () => {
    expect(walkLensPath(narrowed, 'meta')).toMatchObject({ outcome: 'hidden', index: 0 });
    expect(walkLensPath(narrowed, 'org.label')).toMatchObject({ outcome: 'hidden', index: 0 });
    expect(walkLensPath(narrowed, 'posts.author.name')).toMatchObject({
      outcome: 'hidden',
      index: 1,
    });
    expect(walkLensPath(narrowed, 'posts.title').outcome).toBe('resolved');
  });

  test('hidden is also a relation the lens does not turn on at that visit', () => {
    expect(walkLensPath(bare, 'posts.title')).toMatchObject({ outcome: 'hidden', index: 0 });
    expect(walkLensPath(bare, 'org.label')).toMatchObject({ outcome: 'hidden', index: 0 });
    expect(walkLensPath(turnedOn, 'posts.author.posts')).toMatchObject({
      outcome: 'hidden',
      index: 2,
    });
  });

  test('the gate and the walk agree: a hidden path is a violation, a resolved one is not', () => {
    const rule = (field: string) => ({ field, operator: Operator.exists });
    const anyPost = (field: string) =>
      ({ field: 'posts', arrayOperator: 'any', condition: rule(field) }) as Condition;
    expect(validateRuleInLens(anyPost('title'), narrowed).ok).toBe(true);
    expect(validateRuleInLens(anyPost('author.name'), narrowed).ok).toBe(false);
    expect(validateRuleInLens(rule('meta.settings.theme'), bare).ok).toBe(true);
    expect(validateRuleInLens(rule('posts.title'), bare).ok).toBe(false);
  });
});

describe('a later layer closes a sourced column to rules by hiding it, never by shutting its source', () => {
  const sourced: LensNarrowing = {
    ...turnedOn,
    mapDefaults: { app: { models: { User: { sources: { name: true } } } } },
  };
  const closed: LensNarrowing = {
    parent: sourced,
    mapDefaults: { app: { models: { User: { omits: ['name'] } } } },
  };
  const shut: LensNarrowing = {
    parent: sourced,
    mapDefaults: { app: { models: { User: { sources: { name: false } } } } },
  };
  const named = { field: 'name', operator: Operator.contains, value: 'acme' } as Condition;
  const namedByAuthor = {
    field: 'posts',
    arrayOperator: 'any',
    condition: { field: 'author.name', operator: Operator.contains, value: 'acme' },
  } as Condition;
  const nameQueries = (lens: LensNarrowing) =>
    toSourceQueries(lens).filter(({ model, field }) => model === 'User' && field === 'name');

  test('hidden at every visit of the model: the walk and the gate refuse it, a sibling resolves', () => {
    expect(validateNarrowing(closed).ok).toBe(true);
    expect(walkLensPath(closed, 'name')).toMatchObject({ outcome: 'hidden', index: 0 });
    expect(walkLensPath(closed, 'posts.author.name')).toMatchObject({
      outcome: 'hidden',
      index: 2,
    });
    expect(walkLensPath(closed, 'meta').outcome).toBe('resolved');
    expect(walkLensPath(closed, 'posts.title').outcome).toBe('resolved');
    expect(validateRuleInLens(named, closed).errors.map(({ code }) => code)).toEqual([
      'not_in_lens',
    ]);
    expect(validateRuleInLens(namedByAuthor, closed).ok).toBe(false);
    expect(nameQueries(closed)).toEqual([]);
  });

  test('a shut source offers no value and leaves the column readable', () => {
    expect(validateNarrowing(shut).ok).toBe(true);
    expect(walkLensPath(shut, 'name').outcome).toBe('resolved');
    expect(walkLensPath(shut, 'posts.author.name').outcome).toBe('resolved');
    expect(validateRuleInLens(named, shut).ok).toBe(true);
    expect(validateRuleInLens(namedByAuthor, shut).ok).toBe(true);
    expect(nameQueries(shut).length).toBeGreaterThan(0);
    for (const query of nameQueries(shut)) expect(isMatchNothing(query.prisma.where)).toBe(true);
  });
});

describe('toManyHop over a walk: the first to-many relation crossed before the end', () => {
  const crossed = (path: string) =>
    toManyHop(walkLensPath(turnedOn, path).hops.slice(0, -1))?.field;

  test('names it at any depth past it', () => {
    expect(crossed('posts.title')).toBe('posts');
    expect(crossed('posts.author.name')).toBe('posts');
  });

  test('finds none on a column, a list column, a to-one bridge or the to-many relation itself', () => {
    for (const path of ['name', 'tags', 'org.label', 'posts'])
      expect(crossed(path)).toBeUndefined();
  });
});
