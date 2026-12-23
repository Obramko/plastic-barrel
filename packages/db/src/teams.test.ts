import { type ConditionGroup, QueueRuleError } from '@plastic-barrel/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LocationRepository } from './locations.ts';
import { QueueRepository } from './queues.ts';
import { TeamRepository, TeamRuleError } from './teams.ts';
import { createTestDatabase, type TestDatabase } from './test-db.ts';

let test: TestDatabase;
let teams: TeamRepository;
let queues: QueueRepository;
let room: { kind: 'location'; id: string };

const barsik = '11111111-1111-4111-8111-111111111111';
const murka = '22222222-2222-4222-8222-222222222222';
const luna = '33333333-3333-4333-8333-333333333333';

beforeAll(async () => {
  test = await createTestDatabase();
  teams = new TeamRepository(test.db);
  queues = new QueueRepository(test.db);
  room = { kind: 'location', id: (await new LocationRepository(test.db).default()).id };
});

afterAll(async () => {
  await test?.drop();
});

beforeEach(async () => {
  await test.db.deleteFrom('queues').where('preset', 'is', null).execute();
  await test.db.deleteFrom('teams').execute();
});

const only = (teamIds: string[], userIds: string[] = []): ConditionGroup => ({
  type: 'group',
  op: 'and',
  not: false,
  children: [
    {
      type: 'group',
      op: 'or',
      not: true,
      children: [{ type: 'only', not: false, userIds, teamIds }],
    },
  ],
});

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof TeamRuleError || error instanceof QueueRuleError) return error.code;
    throw error;
  }
  return 'done';
}

describe('TeamRepository', () => {
  it('keeps a team with its people, each once, and lists teams by name', async () => {
    const weekend = await teams.create({ name: ' Weekend ', userIds: [luna, luna, murka] });
    await teams.create({ name: 'evening', userIds: [barsik] });
    expect(weekend).toMatchObject({ name: 'Weekend', userIds: [murka, luna], queues: [] });
    expect((await teams.list()).map((team) => team.name)).toEqual(['evening', 'Weekend']);
    const changed = await teams.update(weekend.id, { name: 'WEEKEND', userIds: [barsik] });
    expect(changed).toMatchObject({ id: weekend.id, name: 'WEEKEND', userIds: [barsik] });
  });

  it('refuses a taken name, an empty name, nobody, and a team it does not have', async () => {
    const evening = await teams.create({ name: 'Evening', userIds: [barsik] });
    const weekend = await teams.create({ name: 'Weekend', userIds: [luna] });
    const people = { userIds: [barsik] };
    expect(await codeOf(teams.create({ name: 'EVENING', ...people }))).toBe('team_exists');
    expect(await codeOf(teams.update(weekend.id, { name: 'evening', ...people }))).toBe(
      'team_exists',
    );
    expect(await codeOf(teams.create({ name: '  ', ...people }))).toBe('bad_team');
    expect(await codeOf(teams.create({ name: 'x'.repeat(61), ...people }))).toBe('bad_team');
    expect(await codeOf(teams.update(evening.id, { name: 'Evening', userIds: [] }))).toBe(
      'bad_team',
    );
    const gone = crypto.randomUUID();
    expect(await codeOf(teams.update(gone, { name: 'Gone', ...people }))).toBe('team_not_found');
    expect(await codeOf(teams.delete(gone))).toBe('team_not_found');
    expect((await teams.get(evening.id)).userIds).toEqual([barsik]);
  });

  it('gives a queue the teams it names, and a team the queues that name it', async () => {
    const evening = await teams.create({ name: 'Evening', userIds: [barsik, murka] });
    const queue = await queues.create(room, { name: 'Late', conditions: only([evening.id]) });
    expect(queue.teams).toEqual([{ id: evening.id, name: 'Evening', userIds: [barsik, murka] }]);
    await teams.update(evening.id, { name: 'Evening', userIds: [luna] });
    expect((await queues.get(queue.id)).teams[0]?.userIds).toEqual([luna]);
    expect((await teams.get(evening.id)).queues).toEqual([
      { id: queue.id, name: 'Late', preset: null, owner: room, ownerName: expect.any(String) },
    ]);
  });

  it('refuses a queue with a team the farm does not have', async () => {
    const conditions = only([crypto.randomUUID()]);
    expect(await codeOf(queues.create(room, { name: 'Late', conditions }))).toBe('unknown_team');
    const queue = await queues.create(room, { name: 'Late' });
    expect(await codeOf(queues.update(queue.id, { conditions }))).toBe('unknown_team');
    expect(await codeOf(queues.update(queue.id, { conditions: only(['laser mouse']) }))).toBe(
      'unknown_team',
    );
  });

  it('writes the people of a deleted team into its queues, each once', async () => {
    const evening = await teams.create({ name: 'Evening', userIds: [barsik, murka] });
    const weekend = await teams.create({ name: 'Weekend', userIds: [luna] });
    const both = await queues.create(room, {
      name: 'Both',
      conditions: only([evening.id, weekend.id], [murka]),
    });
    const other = await queues.create(room, { name: 'Other', conditions: only([weekend.id]) });
    expect(await teams.delete(evening.id)).toEqual([both.id]);
    expect((await queues.get(both.id)).conditions).toEqual(only([weekend.id], [murka, barsik]));
    expect((await queues.get(other.id)).conditions).toEqual(only([weekend.id]));
    expect((await teams.list()).map((team) => team.name)).toEqual(['Weekend']);
  });

  it('never leaves a queue with a team deleted while the queue is saved', async () => {
    for (let round = 0; round < 10; round += 1) {
      const team = await teams.create({ name: 'Evening', userIds: [barsik] });
      const queue = await queues.create(room, { name: `Late ${round}` });
      const [saved] = await Promise.all([
        codeOf(queues.update(queue.id, { conditions: only([team.id]) })),
        teams.delete(team.id),
      ]);
      const after = await queues.get(queue.id);
      if (saved === 'unknown_team') expect(after.conditions.children).toEqual([]);
      else {
        const leaf = { type: 'only', not: false, userIds: [barsik] };
        expect(after.conditions.children[0]).toMatchObject({ children: [leaf] });
      }
      expect(after.teams).toEqual([]);
    }
  });
});
