import { player } from '@plastic-barrel/core';
import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { Value } from 'typebox/value';
import { describe, expect, it } from 'vitest';
import { DecisionSchema, decisionOut } from './scheduler-decisions.ts';

describe('a decision as the API answers it', () => {
  it('names the date its order lacks parts for, and what the date dropped (order dates spec)', () => {
    const deadline = cats.at('21:59', 4);
    const dates = [
      { deadline, needed: 100 },
      { deadline: null, needed: 1000 },
    ];
    const farm = cats.input(
      cats.at('10:00'),
      [cats.printer('Whiskers')],
      [
        cats.queue('Day', [
          cats.datedRow('Day', ['Wand handles x10'], 'wands', { made: 200, dates }),
          cats.datedRow('Day', ['Feather clips x24'], 'wands', { made: 0, dates }),
        ]),
      ],
      { orders: { wands: 'active' } },
    );
    const [decision] = player.decide(farm);
    if (decision === undefined) throw new Error('a decision');
    const out = JSON.parse(JSON.stringify(decisionOut(decision, farm)));
    expect(Value.Check(DecisionSchema, out)).toBe(true);
    expect(out.start).toMatchObject({
      plateName: 'Feather clips x24',
      lackingBy: deadline.toISOString(),
      others: [{ plateName: 'Wand handles x10', why: 'not_for_date' }],
    });
  });
});
