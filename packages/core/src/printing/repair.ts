/**
 * Why a printer went to repair (clear-to-repair spec 4): a fixed list kept in code, in the order
 * people see it. Stored as keys, so a label can change without touching the records.
 */
export const REPAIR_REASONS = [
  'clogged_nozzle',
  'adhesion',
  'extruder',
  'mechanical',
  'heating',
  'sensor_or_probe',
  'other',
] as const;

export type RepairReason = (typeof REPAIR_REASONS)[number];

/** The longest note a person can give with "Other". */
export const REPAIR_NOTE_MAX = 200;

/** What a person said about a repair: the reasons ticked, in list order, and the note of "Other". */
export interface RepairDetails {
  reasons: RepairReason[];
  note: string | null;
}

/** A reason that is not in the list, or a note that is too long. */
export class RepairDetailsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepairDetailsError';
  }
}

function isReason(key: string): key is RepairReason {
  return (REPAIR_REASONS as readonly string[]).includes(key);
}

/**
 * The reasons and note as they are stored: known keys in the list's order without repeats, and the
 * trimmed note only when "Other" is ticked and the note has text. Throws `RepairDetailsError` for an
 * unknown key or a note longer than `REPAIR_NOTE_MAX`.
 */
export function repairDetails(
  reasons: readonly string[],
  note: string | null | undefined,
): RepairDetails {
  const unknown = reasons.filter((key) => !isReason(key));
  if (unknown.length > 0) {
    throw new RepairDetailsError(`Unknown repair reasons: ${unknown.join(', ')}`);
  }
  const ticked = REPAIR_REASONS.filter((key) => reasons.includes(key));
  const text = note?.trim() ?? '';
  if (text.length > REPAIR_NOTE_MAX) {
    throw new RepairDetailsError(`The repair note is longer than ${REPAIR_NOTE_MAX} characters`);
  }
  return { reasons: ticked, note: ticked.includes('other') && text !== '' ? text : null };
}
