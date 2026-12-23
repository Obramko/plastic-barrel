import { describe, expect, it } from 'vitest';
import type { DecideLocation } from './player/model.ts';
import {
  type ConditionContext,
  type ConditionGroup,
  type ConditionNode,
  conditionsFromJson,
  conditionsHold,
  conditionsToJson,
  emptyConditions,
  evaluateConditions,
  fromLegacy,
  parseConditions,
  validateConditions,
} from './queue-conditions.ts';
import type { Team } from './teams.ts';

const zone = 'UTC';
const t = (iso: string) => new Date(`${iso}Z`);

/** Murka and Barsik at the cattery; 2026-12-05 is a Saturday, 2026-12-09 a Wednesday. */
function context(
  readyAt: string,
  people: { userId: string | null; from: string; to: string }[],
  options: {
    printAt?: string;
    endsAt?: string;
    presenceEnd?: string | null;
    teams?: Team[];
  } = {},
): ConditionContext {
  const location: DecideLocation = {
    id: 'cattery',
    zone,
    presence: people.map((p) => ({ from: t(p.from), to: t(p.to) })),
    people: people.map((p) => ({ userId: p.userId, from: t(p.from), to: t(p.to) })),
    presenceEnd: options.presenceEnd === undefined ? t(people[0]?.to ?? readyAt) : null,
    visits: [],
    toleranceS: 0,
  };
  if (options.presenceEnd !== undefined && options.presenceEnd !== null) {
    location.presenceEnd = t(options.presenceEnd);
  }
  return {
    plateId: 'wand-handle',
    printAt: t(options.printAt ?? readyAt),
    endsAt: t(options.endsAt ?? readyAt),
    readyAt: t(readyAt),
    location,
    printer: { runouts: () => [] },
    teams: options.teams ?? [],
  };
}

const and = (...children: ConditionNode[]): ConditionGroup => ({
  type: 'group',
  op: 'and',
  not: false,
  children,
});
const or = (...children: ConditionNode[]): ConditionGroup => ({
  type: 'group',
  op: 'or',
  not: false,
  children,
});

/** The owner's "Weekend": (Sat, Sun and while someone is here) or (Mon–Fri and only Murka). */
const weekend = or(
  and({ type: 'days', not: false, days: [6, 7] }, { type: 'here', not: false }),
  and(
    { type: 'days', not: false, days: [1, 2, 3, 4, 5] },
    { type: 'only', not: false, userIds: ['murka'] },
  ),
);

describe('evaluateConditions', () => {
  it('passes the weekend branch on a Saturday while someone is here', () => {
    const ctx = context('2026-12-05T15:00:00', [
      { userId: 'barsik', from: '2026-12-05T09:00:00', to: '2026-12-05T18:00:00' },
    ]);
    const result = evaluateConditions(weekend, ctx);
    expect(result.pass).toBe(true);
    expect(result.children?.map((child) => child.pass)).toEqual([true, false]);
  });

  it('passes the weekday branch on a Wednesday with only Murka on shift', () => {
    const ctx = context('2026-12-09T20:30:00', [
      { userId: 'murka', from: '2026-12-09T09:00:00', to: '2026-12-09T22:00:00' },
    ]);
    expect(evaluateConditions(weekend, ctx).pass).toBe(true);
  });

  it('fails on a Wednesday when Barsik is there too, with a result for every node', () => {
    const ctx = context('2026-12-09T20:30:00', [
      { userId: 'murka', from: '2026-12-09T09:00:00', to: '2026-12-09T22:00:00' },
      { userId: 'barsik', from: '2026-12-09T09:00:00', to: '2026-12-09T22:00:00' },
    ]);
    const result = evaluateConditions(weekend, ctx);
    expect(result.pass).toBe(false);
    expect(result.children?.map((branch) => branch.children?.map((leaf) => leaf.pass))).toEqual([
      [false, true],
      [true, false],
    ]);
    expect(result.children?.[1]?.children?.[1]?.here?.userIds).toEqual(['barsik', 'murka']);
  });

  it('turns a condition and a group over with NOT', () => {
    const ctx = context('2026-12-09T20:30:00', [
      { userId: 'murka', from: '2026-12-09T09:00:00', to: '2026-12-09T22:00:00' },
    ]);
    expect(evaluateConditions(and({ type: 'only', not: true, userIds: ['murka'] }), ctx).pass).toBe(
      false,
    );
    expect(
      evaluateConditions({ ...and({ type: 'days', not: false, days: [6, 7] }), not: true }, ctx)
        .pass,
    ).toBe(true);
  });

  it('passes an empty tree and an empty inner group, and fails an empty group under NOT', () => {
    const ctx = context('2026-12-09T20:30:00', []);
    expect(evaluateConditions(and(), ctx).pass).toBe(true);
    expect(evaluateConditions(or(), ctx).pass).toBe(true);
    expect(evaluateConditions(and(or()), ctx).pass).toBe(true);
    expect(evaluateConditions(and({ ...or(), not: true }), ctx).pass).toBe(false);
  });

  it('keeps the meaning of every condition kind', () => {
    const people = [{ userId: 'murka', from: '2026-12-09T09:00:00', to: '2026-12-09T18:00:00' }];
    const inside = context('2026-12-09T17:00:00', people);
    const after = context('2026-12-09T19:00:00', people);
    const leaf = (node: ConditionNode, ctx: ConditionContext) => evaluateConditions(node, ctx).pass;
    expect(leaf({ type: 'here', not: false }, inside)).toBe(true);
    expect(leaf({ type: 'here', not: false }, after)).toBe(false);
    expect(leaf({ type: 'away', not: false }, after)).toBe(true);
    expect(leaf({ type: 'away', not: false }, inside)).toBe(false);
    // A 14-hour scratching post from Sunday 22:00 runs into Monday.
    const sunday = context('2026-12-07T12:00:00', [], {
      printAt: '2026-12-06T22:00:00',
      endsAt: '2026-12-07T12:00:00',
    });
    expect(leaf({ type: 'days', not: false, days: [6, 7] }, sunday)).toBe(false);
    expect(leaf({ type: 'days', not: false, days: [7, 1] }, sunday)).toBe(true);
    const window = (from: string | null, to: string | null): ConditionNode => ({
      type: 'window',
      not: false,
      from: from === null ? null : t(from),
      to: to === null ? null : t(to),
    });
    expect(leaf(window('2026-12-06T23:00:00', null), sunday)).toBe(false);
    expect(leaf(window(null, '2026-12-07T11:00:00'), sunday)).toBe(false);
    expect(leaf(window('2026-12-06T00:00:00', '2026-12-08T00:00:00'), sunday)).toBe(true);
    const runsOut: ConditionContext = {
      ...after,
      printer: {
        runouts: () => [{ from: t('2026-12-09T23:00:00'), to: t('2026-12-10T01:00:00') }],
      },
    };
    expect(leaf({ type: 'spoolLasts', not: false }, runsOut)).toBe(false);
    expect(leaf({ type: 'spoolLasts', not: false }, after)).toBe(true);
    expect(leaf({ type: 'notOnly', not: false, userIds: ['murka'] }, inside)).toBe(false);
    expect(leaf({ type: 'someOf', not: false, userIds: ['murka', 'barsik'] }, inside)).toBe(true);
    expect(leaf({ type: 'noneOf', not: false, userIds: ['murka'] }, inside)).toBe(false);
  });
});

describe('fromLegacy', () => {
  it('turns today’s fields into one AND group in the dialog’s order', () => {
    expect(
      fromLegacy({
        ends: 'here',
        spoolLasts: true,
        days: [6, 7],
        from: t('2026-12-01T08:00:00'),
        to: null,
        shift: { only: ['murka'], notOnly: [], someOf: ['barsik'], noneOf: [] },
      }),
    ).toEqual(
      and(
        { type: 'here', not: false },
        { type: 'spoolLasts', not: false },
        { type: 'days', not: false, days: [6, 7] },
        { type: 'window', not: false, from: t('2026-12-01T08:00:00'), to: null },
        { type: 'only', not: false, userIds: ['murka'] },
        { type: 'someOf', not: false, userIds: ['barsik'] },
      ),
    );
  });

  it('gives nothing for any time and empty values', () => {
    expect(fromLegacy({ ends: 'any', spoolLasts: false, days: [], from: null, to: null })).toEqual(
      and(),
    );
    expect(fromLegacy({ ends: 'away', spoolLasts: false })).toEqual(
      and({ type: 'away', not: false }),
    );
  });
});

describe('validateConditions', () => {
  it('accepts the owner’s tree', () => {
    expect(validateConditions(weekend)).toBeNull();
  });

  it('refuses more than 50 nodes or more than 8 levels', () => {
    const wide = and(
      ...Array.from({ length: 50 }, (): ConditionNode => ({ type: 'here', not: false })),
    );
    expect(validateConditions(wide)).toBe('too_many');
    let deep: ConditionGroup = and();
    for (let level = 1; level < 8; level += 1) deep = and(deep);
    expect(validateConditions(deep)).toBeNull();
    expect(validateConditions(and(deep))).toBe('too_many');
  });

  it('refuses a condition without a value and a window that ends before it starts', () => {
    expect(validateConditions(and({ type: 'days', not: false, days: [] }))).toBe('bad_condition');
    expect(validateConditions(and({ type: 'days', not: false, days: [8] }))).toBe('bad_condition');
    expect(validateConditions(and({ type: 'only', not: false, userIds: [] }))).toBe(
      'bad_condition',
    );
    expect(validateConditions(and({ type: 'window', not: false, from: null, to: null }))).toBe(
      'bad_condition',
    );
    expect(
      validateConditions(
        and({
          type: 'window',
          not: false,
          from: t('2026-12-05T00:00:00'),
          to: t('2026-12-01T00:00:00'),
        }),
      ),
    ).toBe('bad_window');
  });
});

describe('a tree from JSON a client sent', () => {
  it('reads groups and conditions of known kinds and refuses anything else', () => {
    const sent = {
      type: 'group',
      op: 'or',
      not: false,
      children: [
        { type: 'days', not: false, days: [7, 6, 6] },
        { type: 'window', not: true, from: '2026-12-01T08:00:00Z', to: null },
        { type: 'only', not: false, userIds: ['murka', 'murka'] },
      ],
    };
    expect(parseConditions(sent)).toEqual({
      type: 'group',
      op: 'or',
      not: false,
      children: [
        { type: 'days', not: false, days: [6, 7] },
        { type: 'window', not: true, from: new Date('2026-12-01T08:00:00Z'), to: null },
        { type: 'only', not: false, userIds: ['murka'] },
      ],
    });
    expect(
      conditionsFromJson(conditionsToJson(parseConditions(sent) ?? emptyConditions())),
    ).toEqual(parseConditions(sent));
    expect(parseConditions({ type: 'here', not: false })).toBeNull();
    expect(parseConditions({ ...sent, op: 'xor' })).toBeNull();
    expect(parseConditions({ ...sent, children: [{ type: 'purrs', not: false }] })).toBeNull();
    expect(
      parseConditions({ ...sent, children: [{ type: 'here', not: false, days: [1] }] }),
    ).toBeNull();
    expect(
      parseConditions({
        ...sent,
        children: [{ type: 'window', not: false, from: 'soon', to: null }],
      }),
    ).toBeNull();
  });
});

describe('teams in who is on shift (teams spec)', () => {
  const teams = [{ id: 't-evening', name: 'Evening', userIds: ['barsik', 'murka', 'sokil'] }];
  const at = (userId: string | null) => ({
    userId,
    from: '2026-12-09T14:00:00',
    to: '2026-12-09T22:00:00',
  });
  const passes = (
    type: 'only' | 'notOnly' | 'someOf' | 'noneOf',
    here: (string | null)[],
    userIds: string[] = [],
    not = false,
  ) => {
    const tree = and({ type, not, userIds, teamIds: ['t-evening'] });
    const ctx = context('2026-12-09T20:30:00', here.map(at), { teams });
    const result = evaluateConditions(tree, ctx).pass;
    expect(conditionsHold(tree, ctx)).toBe(result);
    return result;
  };

  it('reads "only team Evening, Luna" as its people and Luna', () => {
    expect(passes('only', ['barsik', 'luna'], ['luna'])).toBe(true);
    expect(passes('only', ['barsik', 'luna', 'ginger'], ['luna'])).toBe(false);
    expect(passes('only', ['barsik', null], ['luna'])).toBe(false);
  });

  it('reads the other three kinds by the team too, and NOT', () => {
    expect(passes('notOnly', ['barsik', 'ginger'])).toBe(true);
    expect(passes('notOnly', ['barsik', 'sokil'])).toBe(false);
    expect(passes('someOf', ['ginger', 'murka'])).toBe(true);
    expect(passes('someOf', ['ginger'])).toBe(false);
    expect(passes('noneOf', ['ginger'])).toBe(true);
    expect(passes('noneOf', ['ginger', 'murka'])).toBe(false);
    expect(passes('noneOf', ['ginger', 'murka'], [], true)).toBe(true);
  });

  it('lets nobody through "only" a team nobody can find', () => {
    const tree = and({ type: 'only', not: false, userIds: [], teamIds: ['gone'] });
    const ctx = context('2026-12-09T20:30:00', [at('barsik')], { teams });
    expect(evaluateConditions(tree, ctx).pass).toBe(false);
  });

  it('takes a team as a value and refuses a condition with neither people nor teams', () => {
    const leaf = { type: 'only', not: false, userIds: [], teamIds: ['t-evening', 't-evening'] };
    const parsed = parseConditions({ ...and(), children: [leaf] });
    expect(parsed?.children).toEqual([{ ...leaf, teamIds: ['t-evening'] }]);
    expect(validateConditions(parsed ?? and())).toBeNull();
    const none = parseConditions({ ...and(), children: [{ ...leaf, teamIds: [] }] });
    expect(none?.children).toEqual([{ type: 'only', not: false, userIds: [] }]);
    expect(validateConditions(none ?? and())).toBe('bad_condition');
    expect(parseConditions({ ...and(), children: [{ ...leaf, teamIds: [3] }] })).toBeNull();
    expect(parseConditions({ ...and(), children: [{ ...leaf, teams: [] }] })).toBeNull();
  });
});
