/**
 * Where an action came from (notifications design section 10): the app, a channel extension such
 * as the chat bot, or the printer itself (a service file, a macro, a print started on a plate).
 */
export type ActionVia = 'web' | 'bot' | 'printer';

/** Who acted and from where; `userId` is null when nobody is known. */
export interface Actor {
  userId: string | null;
  via: ActionVia;
}

/** Actions with their own row in the record of who did what (notifications plan R3). */
export type FarmActionKind = 'plate_cleared' | 'check_confirmed' | 'spool_replaced';

/**
 * One action at the farm: a plate that waited cleared, a check confirmed, a spool replaced, with
 * the person, the channel and the printer as it was then.
 */
export interface FarmAction {
  id: string;
  kind: FarmActionKind;
  /** Null once the printer is deleted. */
  printerId: string | null;
  /** The printer's name at the time. */
  printerName: string;
  /** The printer's location at the time. */
  locationId: string;
  /** The run whose plate was cleared, else the run on the printer then; null without one. */
  runId: string | null;
  userId: string | null;
  via: ActionVia;
  at: Date;
}

/**
 * An action to record. `runId` names the run the person saw on the plate; left out, the store
 * takes the run on the printer, if any.
 */
export type NewFarmAction = Omit<FarmAction, 'id' | 'runId'> & { runId?: string };
