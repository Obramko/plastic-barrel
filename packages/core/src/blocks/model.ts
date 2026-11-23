import type { WeeklyStretch } from '../local-time.ts';

/** How a print block behaves (scheduler spec 5.3). New prints never start inside a block. */
export interface PrintBlockPolicy {
  /** Prints may run on into the block for at most this many minutes; 0 means they end before it. */
  overrunMin: number;
  /** Pre-heat may begin this many minutes before the block ends, so the print begins as it ends. */
  preheatBeforeEndMin: number;
  /**
   * Whether the scheduler starts prints by itself when the block ends. When false, a plate reserved
   * for after the block waits for a start confirmation (scheduler spec 5.4).
   */
  autoStartAfter: boolean;
  /** Whether bed measurements may run inside the block (bed level 13.6). */
  measurementsAllowed: boolean;
}

/** Where a print block applies, from the broadest level to the narrowest (scheduler spec 5.1). */
export type BlockScope =
  | { kind: 'farm' }
  | { kind: 'location'; id: string }
  | { kind: 'place'; id: string }
  | { kind: 'printer'; id: string };

/** When a print block is in force (scheduler spec 5.2). */
export type BlockTiming =
  /** From `from` (null: already) until `until` (null: until someone lifts it). */
  | { kind: 'once'; from: Date | null; until: Date | null }
  /** Every week, in the scope's time zone; a farm-wide block uses the farm's (H15). */
  | { kind: 'weekly'; stretches: WeeklyStretch[] };

/**
 * Whom the author of a block or a clearing hold tells when they set, change or lift it (scheduler
 * spec 5.9): nobody, the people on shift during the window, everyone who works at the location, the
 * admins, or people picked by hand; and whether the group chats get it too.
 */
export interface Announcement {
  recipients: 'nobody' | 'on_shift' | 'location' | 'admins' | { userIds: string[] };
  groupChats: boolean;
}

/** A window in which no new prints start, on the farm, a location, a place or a printer (section 5). */
export interface PrintBlock {
  id: string;
  scope: BlockScope;
  /** Why, in the author's words: "neighbours sleep", "planned power cut". */
  note: string;
  timing: BlockTiming;
  policy: PrintBlockPolicy;
  announce: Announcement;
  /** Who set the block; null once that account is deleted. */
  setById: string | null;
  /** Their username at the time. */
  setBy: string;
  createdAt: Date;
  /** When someone lifted it; null while it is in force or scheduled. */
  liftedAt: Date | null;
  liftedBy: string | null;
}

/**
 * A span in which a printer may not start: the blocks on its chain that overlap, merged, with the
 * strictest policy per field (scheduler spec 5.16). `to` null means until someone lifts it.
 */
export interface BlockedStretch {
  from: Date;
  to: Date | null;
  blockIds: string[];
  notes: string[];
  policy: PrintBlockPolicy;
}
