/**
 * Compares what the scheduler decided in shadow mode with the starts people made (backlog F160),
 * from a farm's database, and writes a Markdown report. Read-only: it runs only SELECTs.
 *
 *   node tools/scheduler-shadow/report.ts --database-url postgres://… [--from 2026-11-15]
 *     [--to 2026-11-22] [--zone Europe/Paris] [--out report.md]
 *
 * `--database-url` falls back to `PB_DATABASE_URL`. The range defaults to the last seven days;
 * `--to` is exclusive. Without `--out` the report goes to standard output. The report holds the
 * farm's own names, so keep it out of the repository.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createDatabase } from '@plastic-barrel/db';
import { compareStarts, renderReport } from './compare.ts';
import { readShadow } from './read.ts';

const DAY_MS = 86_400_000;
const { values } = parseArgs({
  options: {
    'database-url': { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    zone: { type: 'string', default: 'UTC' },
    out: { type: 'string' },
  },
});
const url = values['database-url'] ?? process.env.PB_DATABASE_URL;
if (url === undefined || url === '') {
  console.error('Give the database with --database-url or PB_DATABASE_URL.');
  process.exit(2);
}
// The report reads the time it was asked for; this tool is not domain code.
const to = values.to === undefined ? new Date() : new Date(values.to);
const from =
  values.from === undefined ? new Date(to.getTime() - 7 * DAY_MS) : new Date(values.from);
if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
  console.error('--from and --to must be dates, --from before --to.');
  process.exit(2);
}
const format = new Intl.DateTimeFormat('en-GB', {
  timeZone: values.zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const db = createDatabase(url, 2);
try {
  const data = await readShadow(db, { from, to });
  const report = renderReport(
    compareStarts(data.starts, data.entries),
    data.names,
    (at) => format.format(at).replace(',', ''),
    { from, to },
  );
  if (values.out === undefined) process.stdout.write(report);
  else writeFileSync(values.out, report);
} finally {
  await db.destroy();
}
