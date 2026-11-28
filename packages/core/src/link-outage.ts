/**
 * Printers of one location that drop within this time of each other lost the link together: the
 * server most likely lost its network or VPN path to the location, so one notice tells of all of
 * them instead of one per printer.
 */
export const OUTAGE_WINDOW_MS = 120_000;

/** One printer's link, as the outage check needs it. */
export interface PrinterLink {
  id: string;
  online: boolean;
  /**
   * When the printer went from online to unreachable; null while it is online and for one that has
   * not been online since the server started.
   */
  droppedAt: Date | null;
}

/**
 * The printers of one location that lost the link together, or null when it is not an outage of
 * the location: a printer of it still answers, or fewer than two dropped within
 * `OUTAGE_WINDOW_MS` of the latest drop. A printer that dropped long before is already down on its
 * own and stays out; one that has not been online since the server started counts for nothing.
 */
export function outageGroup(printers: readonly PrinterLink[]): string[] | null {
  if (printers.some((printer) => printer.online)) return null;
  const dropped = printers.flatMap((printer) =>
    printer.droppedAt === null ? [] : [{ id: printer.id, at: printer.droppedAt.getTime() }],
  );
  const latest = Math.max(...dropped.map((printer) => printer.at));
  const group = dropped.filter((printer) => printer.at >= latest - OUTAGE_WINDOW_MS);
  return group.length >= 2 ? group.map((printer) => printer.id) : null;
}
