/**
 * What has to hold before an archive replaces a farm with data, and how the command says it (restore
 * over a farm design, sections 2 and 3).
 */
import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { Clock } from '@plastic-barrel/core';
import type { CountedTable, FarmLoss, OpenRun } from '@plastic-barrel/db';

/** What a person said when they asked for a farm to be replaced. */
export interface ReplaceRequest {
  /** The path of the archive of the current farm, made before anything changes; null when not given. */
  copyTo: string | null;
  /** Whether to go on although something prints or starts. */
  whilePrinting: boolean;
  clock: Clock;
}

/** A replacement that would be wrong to run; nothing has changed. Only the command can ask for one. */
export class ReplaceRefused extends Error {
  readonly code: 'copy_needed' | 'farm_printing' | 'farm_starting';

  constructor(code: ReplaceRefused['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const LABELS: Record<CountedTable, string> = {
  orders: 'orders',
  print_runs: 'prints',
  printers: 'printers',
  parts: 'parts',
  products: 'products',
  plates: 'plates',
  plate_versions: 'plate versions',
  customers: 'customers',
  queue_rows: 'queue rows',
  users: 'people',
};

/** A moment as the command writes it, such as "2026-12-20 03:00 UTC". */
function moment(iso: string): string {
  return `${iso.slice(0, 16).replace('T', ' ')} UTC`;
}

/** The refusal of a farm with data: what the archive would delete, and how to go on. */
export function lossText(archiveCreatedAt: string, losses: readonly FarmLoss[]): string {
  const width = Math.max(...losses.map((loss) => LABELS[loss.table].length));
  const digits = Math.max(...losses.map((loss) => String(loss.total).length));
  const lines = losses.map((loss) => {
    const names = loss.names.length === 0 ? '' : ` (${listed(loss.names, loss.newer)})`;
    const newer = loss.newer === 0 ? '' : `, of them ${loss.newer} newer than the archive${names}`;
    return `  ${LABELS[loss.table].padEnd(width)}  ${String(loss.total).padStart(digits)}${newer}`;
  });
  return [
    `This farm holds data, and nothing has changed. Restoring the archive of ${moment(archiveCreatedAt)} deletes:`,
    ...lines,
    'Changes made since to older orders, plates and settings are lost too.',
    'To replace this farm, add: --replace --copy-to <path of a new archive>',
  ].join('\n');
}

function listed(names: readonly string[], total: number): string {
  const more = total - names.length;
  return `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** The device of the container's own files, which go away with it; null outside a container. */
async function containerDevice(): Promise<number | null> {
  return existsSync('/.dockerenv') ? (await stat('/')).dev : null;
}

/** Checks that the copy can be written where the person said, and outlives the restore there. */
export async function checkCopyPath(
  copyTo: string | null,
  filesDir: string,
  ownDevice?: number | null,
): Promise<string> {
  const refuse = (why: string) => new ReplaceRefused('copy_needed', `${why} Nothing has changed.`);
  if (copyTo === null) {
    throw refuse(
      'Name a new file for the archive of the current farm: --copy-to <path>. It is the way back if this was the wrong farm or the wrong archive.',
    );
  }
  if (existsSync(copyTo)) {
    throw refuse(`${copyTo} exists already. Name a new file for the archive of the current farm.`);
  }
  const folder = dirname(resolve(copyTo));
  if (!existsSync(folder)) throw refuse(`There is no folder ${folder} for the copy.`);
  const path = join(await realpath(folder), basename(copyTo));
  if (existsSync(filesDir) && !relative(await realpath(filesDir), path).startsWith('..')) {
    throw refuse(
      `${copyTo} is in PB_FILES_DIR, whose files the restore replaces. Keep the copy somewhere else.`,
    );
  }
  const own = ownDevice === undefined ? await containerDevice() : ownDevice;
  if ((await stat(folder)).dev === own) {
    throw refuse(
      `${copyTo} is inside the container and would go away with it. Mount a folder of this machine and put the copy there.`,
    );
  }
  return path;
}

const STARTING: ReadonlySet<string> = new Set([
  'waiting_for_power',
  'uploading',
  'preheating',
  'starting',
]);

/** Refuses while the farm last saw a print or a start under way. */
export function checkNothingRuns(runs: readonly OpenRun[]): void {
  const named = (list: readonly OpenRun[]) =>
    list.map((run) => `  ${run.printer}${run.plate === null ? '' : `: ${run.plate}`}`).join('\n');
  const printing = runs.filter((run) => !STARTING.has(run.state));
  if (printing.length > 0) {
    throw new ReplaceRefused(
      'farm_printing',
      `These printers were printing when the server last saw them:\n${named(printing)}\nNothing has changed. Wait until they finish, or add --while-printing: the prints go on, and the restored farm records them as prints it did not start, without their orders.`,
    );
  }
  const starting = runs.filter((run) => STARTING.has(run.state));
  if (starting.length > 0) {
    throw new ReplaceRefused(
      'farm_starting',
      `A print was starting on these printers when the server stopped:\n${named(starting)}\nNothing has changed. Start the server, let the starts finish or cancel them, and stop it again. If it no longer starts, add --while-printing; a bed may then stay hot, because the restored farm does not know that this one heated it.`,
    );
  }
}
