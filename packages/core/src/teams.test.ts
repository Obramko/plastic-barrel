import { describe, expect, it } from 'vitest';
import type { ConditionGroup, ConditionNode } from './queue-conditions.ts';
import { conditionsFromJson, conditionsToJson } from './queue-conditions.ts';
import { listedPeople, type Team, teamIdsOf, writeOutTeams } from './teams.ts';

const evening: Team = { id: 't-evening', name: 'Evening', userIds: ['barsik', 'murka', 'sokil'] };
const weekend: Team = { id: 't-weekend', name: 'Weekend', userIds: ['luna', 'murka'] };

const and = (...children: ConditionNode[]): ConditionGroup => ({
  type: 'group',
  op: 'and',
  not: false,
  children,
});

describe('listedPeople', () => {
  it('gives the people named and the people of the teams, each once', () => {
    const leaf = { userIds: ['luna', 'murka'], teamIds: [evening.id] };
    expect(listedPeople(leaf, [evening, weekend])).toEqual(['luna', 'murka', 'barsik', 'sokil']);
  });

  it('takes a team nobody can find for nobody', () => {
    expect(listedPeople({ userIds: [], teamIds: ['gone'] }, [evening])).toEqual([]);
  });
});

describe('teamIdsOf', () => {
  it('finds every team of a tree once, in nested groups too', () => {
    const tree = and(
      { type: 'only', not: false, userIds: [], teamIds: [evening.id] },
      and(
        { type: 'days', not: false, days: [6] },
        { type: 'noneOf', not: true, userIds: ['luna'], teamIds: [weekend.id, evening.id] },
      ),
    );
    expect(teamIdsOf(tree)).toEqual([evening.id, weekend.id]);
    expect(teamIdsOf(and())).toEqual([]);
  });
});

describe('writeOutTeams', () => {
  const tree = and(
    { type: 'only', not: false, userIds: ['murka'], teamIds: [evening.id] },
    and({ type: 'noneOf', not: true, userIds: [], teamIds: [weekend.id, evening.id] }),
  );

  it('puts the people of the given teams in their place and leaves other teams', () => {
    expect(writeOutTeams(tree, [evening])).toEqual(
      and(
        { type: 'only', not: false, userIds: ['murka', 'barsik', 'sokil'] },
        and({
          type: 'noneOf',
          not: true,
          userIds: ['barsik', 'murka', 'sokil'],
          teamIds: [weekend.id],
        }),
      ),
    );
  });

  it('leaves no team when every team is given, and does not change the tree it got', () => {
    const before = structuredClone(tree);
    expect(teamIdsOf(writeOutTeams(tree, [evening, weekend]))).toEqual([]);
    expect(tree).toEqual(before);
  });

  it('survives JSON', () => {
    expect(conditionsFromJson(conditionsToJson(tree))).toEqual(tree);
  });
});
