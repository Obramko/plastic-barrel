/**
 * Replays a farm's print history through the scheduler engine (main spec 8.6). See `README.md`.
 *
 *   node tools/scheduler-sim/replay.ts export <database url> <dir>
 *   node tools/scheduler-sim/replay.ts compare <database url | export dir> <out dir> [marks.json]
 *
 * Point it at a restored copy of a farm's database, never the live one, and keep the export, the
 * marks and the report out of the repository (`.local-data/` is ignored).
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDatabase } from '@plastic-barrel/db';
import { replayStarts } from './history/compare.ts';
import { Farm } from './history/farm-at.ts';
import { exportHistory, type History, readExport, readHistory } from './history/history.ts';
import { readMarks } from './history/marks.ts';
import { matchRate, writeReport } from './history/report.ts';

const USAGE = `usage:
  node tools/scheduler-sim/replay.ts export <database url> <dir>
  node tools/scheduler-sim/replay.ts compare <database url | export dir> <out dir> [marks.json]`;

const isUrl = (from: string) => /^postgres(ql)?:\/\//.test(from);

/** The URL without its password, to name the source in the report. */
function sourceName(from: string): string {
  if (!isUrl(from)) return from;
  const url = new URL(from);
  url.password = '';
  return url.toString();
}

async function fromDatabase<T>(
  url: string,
  read: (db: ReturnType<typeof createDatabase>) => Promise<T>,
) {
  const db = createDatabase(url, 2);
  try {
    return await read(db);
  } finally {
    await db.destroy();
  }
}

async function load(from: string): Promise<History> {
  if (isUrl(from)) return fromDatabase(from, readHistory);
  if (existsSync(from) && statSync(from).isDirectory()) return readExport(from);
  throw new Error(`${from} is neither a database URL nor an export directory`);
}

async function main(argv: string[]): Promise<number> {
  const [command, from, to, marksPath] = argv;
  if (command === 'export' && from !== undefined && to !== undefined && isUrl(from)) {
    const history = await fromDatabase(from, (db) => exportHistory(db, to));
    console.log(`${history.runs.length} print runs exported into ${to}`);
    return 0;
  }
  if (command === 'compare' && from !== undefined && to !== undefined) {
    const farm = new Farm(await load(from), readMarks(marksPath));
    const zone = farm.settings.timeZone;
    const clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const replay = replayStarts(
      farm,
      (at) => clock.format(at).replace(',', ''),
      (done, total) => {
        if (done % 50 === 0) console.log(`${done} of ${total} starts`);
      },
    );
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, 'replay.json'), `${JSON.stringify(replay, null, 1)}\n`);
    writeFileSync(
      join(to, 'report.md'),
      writeReport(replay, { source: sourceName(from), marks: marksPath ?? null, timeZone: zone }),
    );
    const { agree, judged } = matchRate(replay.starts);
    console.log(
      `${replay.starts.length} starts replayed, the same plate for ${agree} of ${judged}; report in ${join(to, 'report.md')}`,
    );
    return 0;
  }
  console.error(USAGE);
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
