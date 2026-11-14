/**
 * Replays synthetic farms through the scheduler engine in `@plastic-barrel/core` and prints the
 * metrics the design names (spec 8.5): idle printer-hours, visits, missed deadlines and power
 * peaks. The farms are made up; `replay.ts` replays a real farm's print history (spec 8.6).
 *
 *   node tools/scheduler-sim/sim.ts             metrics for every scenario and strategy
 *   node tools/scheduler-sim/sim.ts --explain   also every decision of the last run
 */
import { explain } from '@plastic-barrel/core';
import {
  printBlocksAtHome,
  type Scenario,
  twoDayCatFarm,
  twoOperatorsWithChanges,
} from './scenario.ts';
import { type Metrics, STRATEGIES, type Strategy, simulate } from './simulate.ts';

const verbose = process.argv.includes('--explain');
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const hhmm = (at: Date) => clock.format(at).replace(',', '');
const lookahead = STRATEGIES[2] as Strategy;

const runs: { scenario: Scenario; strategies: Strategy[] }[] = [
  { scenario: twoDayCatFarm(), strategies: STRATEGIES },
  {
    scenario: twoOperatorsWithChanges(),
    strategies: [
      STRATEGIES[0] as Strategy,
      { ...lookahead, name: 'idle rule + lookahead, deaf to changes', hearsChanges: false },
      { ...lookahead, name: 'idle rule + lookahead, hears changes' },
    ],
  },
  {
    scenario: printBlocksAtHome(),
    strategies: [STRATEGIES[0] as Strategy, lookahead],
  },
];

function table(scenario: Scenario, results: Metrics[]): void {
  const name = (id: string) => scenario.farm.people[id]?.name ?? id;
  const orderName = (id: string) => scenario.orders.find((o) => o.id === id)?.name ?? id;
  const header = [
    'strategy',
    'idle h',
    'start wait h',
    'prints',
    'visits',
    'visits by operator',
    'changed',
    'blocked h',
    'past overrun h',
    'runouts',
    'missed deadlines',
    'flagged at risk',
    'power peak',
  ];
  const rows = results.map((m) => [
    m.strategy,
    m.idleHours.toFixed(1),
    m.startWaitHours.toFixed(1),
    String(m.prints),
    String(m.visits),
    Object.entries(m.visitsByOperator)
      .map(([id, count]) => `${name(id)} ${count}`)
      .join(', ') || '-',
    String(m.changedReservations),
    m.blockedHours.toFixed(1),
    m.pastOverrunHours.toFixed(1),
    String(m.runouts),
    m.missedDeadlines.join(', ') || '-',
    Object.entries(m.firstAtRisk)
      .map(([id, at]) => `${orderName(id)} ${hhmm(at)}`)
      .join(', ') || '-',
    m.powerPeaks.map((p) => `${p.source} ${p.peak}/${p.capacity}`).join(', '),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  for (const row of [header, ...rows]) {
    console.log(
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd(),
    );
  }
}

console.log('Scheduler simulation on synthetic farms; replay.ts replays real print history.\n');
runs.forEach(({ scenario, strategies }, runIndex) => {
  const results = strategies.map((strategy, index) =>
    simulate(
      scenario,
      strategy,
      verbose && runIndex === runs.length - 1 && index === strategies.length - 1
        ? (at, decisions, input) => {
            const lines = decisions.flatMap((d) => explain(d, input, hhmm));
            if (lines.length > 0) console.log(`${hhmm(at)}\n  ${lines.join('\n  ')}\n`);
          }
        : undefined,
    ),
  );
  console.log(`${scenario.name}:`);
  table(scenario, results);
  console.log('');
});
console.log(
  'idle h: printer-hours finished, paused for a spool or waiting for a start confirmation: ' +
    'waiting for a person. ' +
    'changed: reserved plates replaced before their pre-heat began. blocked h: cleared or reserved ' +
    'inside a print block. past overrun h: still printing in a block after its overrun, because a print ran long. ' +
    'flagged at risk: when the deadline forecast first flagged an order.',
);
