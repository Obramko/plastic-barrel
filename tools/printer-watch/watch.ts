/**
 * Read-only development watcher: connects to the printers listed in `.local-data/printers.json`
 * (`[{ "name", "baseUrl", "apiKey" }]`, gitignored) and prints one line per state change.
 *
 *   node tools/printer-watch/watch.ts [--record <dir under .local-data>] [--duration <seconds>]
 *
 * With --record, every raw incoming WebSocket message is appended to `<dir>/<printer>.jsonl`.
 * The adapter only sends read-only Moonraker methods (see READ_ONLY_METHODS).
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { createMoonrakerAdapter } from '@plastic-barrel/adapter-moonraker';
import {
  applySnapshot,
  estimateRemainingS,
  initialRuntime,
  type PrinterSnapshot,
  technicalState,
} from '@plastic-barrel/core';

interface PrinterEntry {
  name: string;
  baseUrl: string;
  apiKey: string | null;
}

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function describe(snapshot: PrinterSnapshot, state: string): string {
  const bed = snapshot.heaters.find((heater) => heater.kind === 'bed');
  const progress =
    snapshot.job.progress === null ? '' : ` ${Math.round(snapshot.job.progress * 100)}%`;
  const remaining = estimateRemainingS(snapshot.job);
  return [
    state,
    `job=${snapshot.job.state}${progress}`,
    bed === undefined ? '' : `bed=${bed.temperature.toFixed(0)}/${bed.target.toFixed(0)}`,
    remaining === null ? '' : `left=${Math.round(remaining / 60)}min`,
  ]
    .filter((part) => part !== '')
    .join(' ');
}

const root = resolve(import.meta.dirname, '../..');
const configPath = argValue('--config') ?? join(root, '.local-data/printers.json');
const recordDir = argValue('--record');
const durationS = Number(argValue('--duration') ?? 0);

if (
  recordDir !== undefined &&
  !resolve(recordDir).startsWith(`${join(root, '.local-data')}${sep}`)
) {
  console.error('Recordings may only be written inside .local-data/.');
  process.exit(2);
}
if (recordDir !== undefined) mkdirSync(recordDir, { recursive: true });

const printers = JSON.parse(readFileSync(configPath, 'utf8')) as PrinterEntry[];
const adapters = printers.map((printer) => {
  const recordFile =
    recordDir === undefined ? undefined : join(recordDir, `${slug(printer.name)}.jsonl`);
  const adapter = createMoonrakerAdapter(
    { baseUrl: printer.baseUrl, apiKey: printer.apiKey },
    {
      version: 'dev-watch',
      ...(recordFile === undefined
        ? {}
        : { onRawMessage: (text) => appendFileSync(recordFile, `${text}\n`) }),
    },
  );
  let runtime = initialRuntime;
  let lastLine = '';
  adapter.subscribe((event) => {
    if (event.type === 'snapshot') {
      runtime = applySnapshot(runtime, event.snapshot);
      const line = describe(event.snapshot, technicalState(event.snapshot, runtime));
      if (line !== lastLine) {
        lastLine = line;
        console.log(`${printer.name}: ${line}`);
      }
    } else if (event.type === 'capabilities') {
      console.log(`${printer.name}: capabilities ${[...event.capabilities].sort().join(', ')}`);
    }
  });
  adapter.start();
  return adapter;
});

async function stopAll(): Promise<void> {
  await Promise.all(adapters.map((adapter) => adapter.stop()));
  process.exit(0);
}

process.on('SIGINT', () => void stopAll());
if (durationS > 0) setTimeout(() => void stopAll(), durationS * 1000);
