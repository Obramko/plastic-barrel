/**
 * What moved a spool onto or off a printer's tool: the printer reported it (`printer`), a person
 * picked the spool (`picked`), "spool replaced" picked it (`replaced`), the spool was taken to another
 * printer (`taken`), or the printer was archived (`archived`).
 */
export type SpoolChangeCause = 'printer' | 'picked' | 'replaced' | 'taken' | 'archived';

/** What one tool of a printer holds now; `tool` null is the active spool of a printer without tools. */
export interface LoadedSpool {
  tool: number | null;
  /** The Spoolman spool, with its filament when known; null when the tool holds none. */
  spool: { id: string; filamentId: string | null } | null;
}

/** A stretch of time one Spoolman spool sat on one tool of a printer. */
export interface SpoolStretch {
  id: string;
  printerId: string;
  /** The tool, from 0; null for the active spool of a printer without tools. */
  tool: number | null;
  spoolId: string;
  /** Spoolman's id of the spool's filament when it was loaded; null when it was not known. */
  filamentId: string | null;
  loadedAt: Date;
  loadedBy: SpoolChangeCause;
  /** When the spool left the tool; null while it is still on it. */
  unloadedAt: Date | null;
  unloadedBy: SpoolChangeCause | null;
}
