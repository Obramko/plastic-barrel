import type { Me, Notification, PrinterView } from '../app/api.ts';
import type { ArchivedPrinterDetail } from '../features/archive/queries.ts';
import type { PrinterLogEntry } from '../features/printer/HealthPanel.tsx';
import { fakeFetch, printer, visitResponse } from './fixtures.ts';

export const MITTENS_ID = '00000000-0000-4000-8000-000000000031';
export const BISCUIT_ID = '00000000-0000-4000-8000-000000000032';
export const PUMPKIN_ID = '00000000-0000-4000-8000-000000000033';

/** Mittens, archived from a place, with a long history. */
export function archivedPrinter(
  overrides: Partial<ArchivedPrinterDetail> = {},
): ArchivedPrinterDetail {
  return {
    id: MITTENS_ID,
    name: 'Mittens',
    modelName: 'Tabby 250',
    imageId: null,
    archivedAt: '2026-10-28T14:02:00.000Z',
    archivedFrom: { placeName: 'left rack', row: 1, column: 2, locationName: 'Warehouse' },
    counts: { log: 300, bedMeasurements: 12, configVersions: 8 },
    ...overrides,
  };
}

export const archivedLogEntry = (overrides: Partial<PrinterLogEntry> = {}): PrinterLogEntry => ({
  id: '00000000-0000-4000-8000-0000000000e1',
  condition: 'archived',
  subject: 'alice',
  severity: 'info',
  message: null,
  value: null,
  raisedAt: '2026-10-28T14:02:00.000Z',
  clearedAt: '2026-10-28T14:02:00.000Z',
  via: null,
  failed: false,
  ...overrides,
});

export interface ArchiveServerOptions {
  /** The archive, in the order the server sends it. */
  archive?: ArchivedPrinterDetail[];
  /** The printers on the farm. */
  printers?: PrinterView[];
  /** Names of printers on the farm that a restore cannot take. */
  taken?: string[];
  /** What the archive list answers instead of the list. */
  listStatus?: number;
  /** What deleting answers instead of removing the printer. */
  deleteAnswer?: { status: number; body: unknown };
  log?: PrinterLogEntry[];
  notifications?: Notification[];
  backups?: unknown;
  measurements?: unknown[];
}

/** A fake server holding an archive that restoring and deleting change. */
export function serveArchive(user: Me, options: ArchiveServerOptions = {}) {
  let archive = options.archive ?? [archivedPrinter()];
  let farm = options.printers ?? [printer({ id: BISCUIT_ID, name: 'Biscuit' })];
  const detail = (id: string) => archive.find((entry) => entry.id === id);
  return fakeFetch((method, path, body, query) => {
    if (path === '/api/auth/me') return { status: 200, body: user };
    if (path === '/api/printers' && method === 'GET') return { status: 200, body: farm };
    if (path === '/api/visit') return { status: 200, body: visitResponse() };
    if (path === '/api/places') return { status: 200, body: [] };
    if (path === '/api/archive/printers') {
      if (options.listStatus !== undefined) {
        return { status: options.listStatus, body: { error: 'Broken' } };
      }
      return {
        status: 200,
        body: archive.map(({ counts: _counts, ...entry }) => entry),
      };
    }
    const archived = /^\/api\/archive\/printers\/([^/]+)(\/restore)?$/.exec(path);
    if (archived !== null) {
      const id = archived[1] as string;
      const entry = detail(id);
      if (entry === undefined) return { status: 404, body: { code: 'printer_not_found' } };
      if (archived[2] === undefined) return { status: 200, body: entry };
      const wanted = (body as { name?: string } | undefined)?.name ?? entry.name;
      if ((options.taken ?? []).includes(wanted)) {
        return { status: 409, body: { code: 'name_taken', error: 'Taken' } };
      }
      const restored = printer({ id, name: wanted, place: null });
      farm = [...farm, restored];
      archive = archive.filter((one) => one.id !== id);
      return { status: 200, body: restored };
    }
    if (method === 'DELETE' && path.startsWith('/api/printers/')) {
      if (options.deleteAnswer !== undefined) return options.deleteAnswer;
      const id = path.slice('/api/printers/'.length);
      archive = archive.filter((one) => one.id !== id);
      return { status: 204 };
    }
    if (path.endsWith('/log')) return { status: 200, body: options.log ?? [archivedLogEntry()] };
    if (path.endsWith('/bed-measurements')) {
      return { status: 200, body: { items: options.measurements ?? [] } };
    }
    if (path.endsWith('/config-backups')) {
      return { status: 200, body: options.backups ?? { lastRun: null, files: [] } };
    }
    if (path === '/api/notifications') {
      const printerId = query.get('printerId');
      const unread = query.get('unread') === 'true';
      const shown = (options.notifications ?? []).filter(
        (item) =>
          (printerId === null || item.printerId === printerId) && (!unread || item.readAt === null),
      );
      return { status: 200, body: shown };
    }
    return { status: 404, body: { error: 'Not found' } };
  });
}
