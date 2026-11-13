import type { SpoolsUnloaded } from '@plastic-barrel/core';

export interface EmptySpoolArchiveDeps {
  /** Whether the farm setting `spoolAutoArchive` is on now. */
  enabled: () => Promise<boolean>;
  /** Whether the spool sits on any tool of any printer now. */
  isLoaded: (spoolId: string) => Promise<boolean>;
  spoolman: {
    /** The spool as Spoolman has it now; throws when Spoolman cannot be read. */
    spool(spoolId: string): Promise<{ remainingG: number | null; archived: boolean }>;
    archiveSpool(spoolId: string): Promise<void>;
  };
  /** Says in the printer's log that the farm archived the spool. */
  record: (printerId: string, spoolId: string, at: Date) => Promise<void>;
  warn: (message: string, error: unknown) => void;
}

/**
 * Archives in Spoolman each spool that left the printer with nothing left on it (spec 4.5.15): the
 * farm setting is on, Spoolman says 0 g or less remains, the spool is not archived yet and it is on
 * no other printer or tool. A spool taken to another printer is left alone. A failure is logged and
 * the next spool is tried; it never fails the spool change.
 */
export async function archiveEmptySpools(
  change: SpoolsUnloaded,
  deps: EmptySpoolArchiveDeps,
): Promise<void> {
  if (change.cause === 'taken' || change.cause === 'archived') return;
  try {
    if (!(await deps.enabled())) return;
  } catch (error) {
    deps.warn('Could not read the setting for archiving empty spools', error);
    return;
  }
  for (const spoolId of change.spoolIds) {
    try {
      if (await deps.isLoaded(spoolId)) continue;
      const spool = await deps.spoolman.spool(spoolId);
      if (spool.archived || spool.remainingG === null || spool.remainingG > 0) continue;
      await deps.spoolman.archiveSpool(spoolId);
      await deps.record(change.printerId, spoolId, change.at);
    } catch (error) {
      deps.warn(`Could not archive the empty spool ${spoolId} in Spoolman`, error);
    }
  }
}
