/**
 * A simulated day and night of the simple player, faster than real time (scheduler rethink stage 5):
 * `node tools/player-day/day.ts [hours]`. Needs the development PostgreSQL (`pnpm db:up`).
 *
 * The real server runs in this process on a test database with a fake clock, and four simulated
 * Moonraker printers named after cats, all in auto. Someone is at the cat room from 08:00 to 18:00
 * with lunch from 12:00 to 13:00. The location's queues hold cat toy plates: Day a wand handle and
 * feather clips, Night a laser mouse and a scratching post base, The rest post caps. The person goes
 * when the farm calls a visit and clears every plate that waits; a print ends when the farm expects.
 * The clock moves a minute at a time. At the end it prints the starts, the idle time per printer, the
 * plates each visit cleared, and the decisions that started nothing, with why.
 */
import { Readable } from 'node:stream';
import { GCODE_KIND } from '@plastic-barrel/db';
import { fixture, printFarm, until } from '../../packages/api/src/print-test-support.ts';

const HOURS = Number(process.argv[2] ?? 24);
const STEP_MS = 60_000;
const wall = performance.now();

const farm = await printFarm();
const { t } = farm;
await t.settings.setFarm({ timeZone: 'UTC', printerPathTemplate: '{plate}' }, t.clock.now());
await t.createUser('tabby', 'purr-purr-purr', ['admin']);
const session = await t.login('tabby', 'purr-purr-purr');
const call = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => {
  const response = await t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload }),
  });
  return response.json();
};

// Every plate's slot prints the farm's black PLA, so no start waits for a person to map it.
await t.colours.linkProfile(farm.pla, ['cat-black']);

const names = ['Whiskers', 'Mittens', 'Tom', 'Luna'];
const printers: Array<{ id: string; name: string; sim: (typeof farm.sims)[number] }> = [];
for (const name of names) {
  const { id, sim } = await farm.addPrinter(name);
  sim.setHeatRate('heater_bed', 2);
  await t.farm.setMode(id, 'auto');
  printers.push({ id, name, sim });
}

const lengths = new Map<string, number>();

/** A plate of the cat toy catalog with its own print time and yield. */
async function toy(name: string, hours: number, partName: string, count: number) {
  const { id: partId } = await t.parts.create(partName);
  const stored = await t.files.put(
    Readable.from([fixture('orca-wand-handles-one-slot.gcode')]),
    GCODE_KIND,
  );
  const plate = await t.plates.create({ name, printerProfileId: farm.catTower, requiredTags: [] });
  const version = await t.plates.addVersion(plate.id, {
    yields: { [partId]: count },
    slots: [{ slot: 0, filamentProfileId: farm.pla, grams: 30 }],
    bedTempC: 60,
    durationS: Math.round(hours * 3600),
  });
  await t.database.db.transaction().execute(async (trx) => {
    await t.plateFiles.attach(trx, version.id, 'marked', stored.sha256);
  });
  // The simulators print the file as long as the plate takes.
  for (const sim of farm.sims)
    sim.setFileMetadata(`${name}.gcode`, { estimated_time: hours * 3600 });
  lengths.set(`${name}.gcode`, hours * 3600);
  return { plateId: plate.id, partId, count };
}

const handles = await toy('Wand handles x10', 4, 'Wand handle', 10);
const handlesSmall = await toy('Wand handles x6', 2.5, 'Wand handle small', 6);
const clips = await toy('Feather clips x24', 1.75, 'Feather clip', 24);
const mouse = await toy('Laser mouse x4', 7, 'Laser mouse', 4);
const base = await toy('Scratching post base', 12, 'Post base', 1);
const caps = await toy('Post caps x4', 1.5, 'Post cap', 4);

const nameOf = new Map(printers.map((printer) => [printer.id, printer.name]));

const firstPrinter = printers[0];
if (firstPrinter === undefined) throw new Error('No printers');
const walk = await t.queues.forPrinter(firstPrinter.id);
const locationId = walk.locationId;
const queueOf = (preset: string) => {
  const found = walk.location.find((queue) => queue.preset === preset);
  if (found === undefined) throw new Error(`No ${preset} queue`);
  return found.id;
};
const add = async (
  preset: string,
  plateIds: string[],
  part: string,
  target: number,
  group: { newAt: number } | { join: number } = { newAt: 1_000 },
) => t.queues.addRow(queueOf(preset), { plateIds, targets: { [part]: target }, rules: {} }, group);
// Day: wand handles, smaller handles, then feather clips. Night: laser mice and a post base in one
// group, so the plate that ends nearest the morning visit goes. The rest: post caps. Manual: two
// plates of handles someone wants first.
await add('manual', [handles.plateId], handles.partId, 20);
await add('day', [handles.plateId], handles.partId, 60);
await add('day', [handlesSmall.plateId], handlesSmall.partId, 30);
await add('day', [clips.plateId], clips.partId, 96);
await add('night', [mouse.plateId], mouse.partId, 16);
await add('night', [base.plateId], base.partId, 2, { join: 1 });
await add('rest', [caps.plateId], caps.partId, 40);

await call('PUT', `/api/locations/${locationId}/hours`, {
  weekly: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '08:00', to: '18:00' })),
  breaks: [{ days: [1, 2, 3, 4, 5, 6, 7], from: '12:00', to: '13:00' }],
});

// Start at 07:00 on Monday 26 October 2026, an hour before people come.
await t.lightSchedule.advance(4 * 3_600_000);
const startedAt = t.clock.now();
await call('PUT', '/api/scheduler/mode', { mode: 'player' });

const idleMs = new Map<string, number>(printers.map((printer) => [printer.id, 0]));
const waitMs = new Map<string, number>(printers.map((printer) => [printer.id, 0]));
const visits: Array<{ at: Date; printers: string[] }> = [];
const hhmm = (at: Date) => at.toISOString().slice(11, 16);
const day = (at: Date) => (at.getUTCDate() === startedAt.getUTCDate() ? '' : '+1 ');
const present = (at: Date) => {
  const h = at.getUTCHours();
  return h >= 8 && h < 18 && h !== 12;
};

for (let step = 0; step < (HOURS * 3_600_000) / STEP_MS; step++) {
  const now = t.clock.now();
  for (const { id } of printers) {
    const view = t.farm.view(id);
    if (view === null) continue;
    if (view.state === 'idle') idleMs.set(id, (idleMs.get(id) ?? 0) + STEP_MS);
    if (view.state === 'awaiting_clear') waitMs.set(id, (waitMs.get(id) ?? 0) + STEP_MS);
  }
  // The person goes when the farm calls, while someone is there, and clears every waiting plate.
  if (present(now)) {
    const plan = await call('GET', '/api/visit');
    const shouldGoAt: string | null = plan?.locations?.[0]?.plan?.next?.shouldGoAt ?? null;
    const waiting = printers.filter(({ id }) => t.farm.view(id)?.state === 'awaiting_clear');
    if (waiting.length > 0 && shouldGoAt !== null && Date.parse(shouldGoAt) <= now.getTime()) {
      await t.farm.clearPlates(
        waiting.map(({ id }) => id),
        { userId: null, via: 'web' },
      );
      visits.push({ at: now, printers: waiting.map(({ name }) => name) });
    }
  }
  for (const { sim } of printers) sim.tick(STEP_MS / 1000);
  await t.lightSchedule.advance(STEP_MS);
  await t.player.idle();
  // Real network work (uploads, commands) takes real time: no fake minute passes during it.
  await until(
    'starts to settle',
    async () =>
      (await t.runs.openRuns()).every(
        (run) => !['uploading', 'starting', 'waiting_for_power'].includes(run.state),
      ),
    2_000,
  );
}
await until('the last run', async () => true);

const runs = (await t.runs.list({ limit: 500 })).filter((run) => run.startedBy === null);
const log = (await call('GET', '/api/scheduler/decision-log?limit=500')).entries as Array<{
  at: string;
  printerName: string;
  kind: string;
  sentence: string;
  outcome: string;
  outcomeReason: string | null;
  decision: unknown;
}>;

console.log(
  `Simulated ${HOURS} h from ${startedAt.toISOString()} in ${((performance.now() - wall) / 1000).toFixed(0)} s.`,
);
console.log('\nStarts:');
for (const run of [...runs].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
  console.log(
    `  ${day(run.createdAt)}${hhmm(run.createdAt)}  ${nameOf.get(run.printerId ?? '')}  ${run.path}  ${run.state}/${run.outcome ?? ''}`,
  );
}
console.log('\nPer printer: starts, idle and ready, waiting for a person (minutes):');
for (const { id, name } of printers) {
  const count = runs.filter((run) => run.printerId === id).length;
  console.log(
    `  ${name}: ${count} starts, idle ${(idleMs.get(id) ?? 0) / 60_000}, waiting ${(waitMs.get(id) ?? 0) / 60_000}`,
  );
}
console.log('\nVisits (plates cleared):');
for (const visit of visits)
  console.log(
    `  ${day(visit.at)}${hhmm(visit.at)}  ${visit.printers.length}: ${visit.printers.join(', ')}`,
  );
console.log('\nDecisions that started nothing, and dropped starts:');
for (const entry of [...log].reverse()) {
  if (entry.outcome === 'started') continue;
  console.log(
    `  ${day(new Date(entry.at))}${hhmm(new Date(entry.at))}  ${entry.outcome}${entry.outcomeReason === null ? '' : ` (${entry.outcomeReason})`}  ${entry.sentence}`,
  );
}
console.log('\nStart sentences:');
for (const entry of [...log].reverse()) {
  if (entry.outcome !== 'started') continue;
  console.log(`  ${day(new Date(entry.at))}${hhmm(new Date(entry.at))}  ${entry.sentence}`);
  if (process.env.OTHERS === '1') console.log(`      ${JSON.stringify(entry.decision)}`);
}
await farm.close();
