import type { PresenceCommand } from '@plastic-barrel/channel-kit';

/** What a presence button under a day thread's head asks for: a command, or the "More…" list. */
export type SpacePresenceKind = PresenceCommand | 'more';

/**
 * The data of a presence button in a space: `dp:` presses the button under the head, `dpl:` the
 * same when the space must still say which location, and `dps:` is **Done** in its dialog.
 */
export const SPACE_PRESENCE_DATA =
  /^dp([ls]?):(staying|coming|break|leaving|skip|more|dropby|free|busy)$/;

/** The kinds that ask for a time before they act. */
const ASKS_TIME = new Set<SpacePresenceKind>([
  'staying',
  'coming',
  'break',
  'more',
  'dropby',
  'free',
]);

/** The data of a presence button; `location` when the space must still say which location. */
export function spacePresenceData(kind: SpacePresenceKind, location = false): string {
  return `dp${location ? 'l' : ''}:${kind}`;
}

/** Whether a press of the button opens a dialog rather than acting at once. */
export function opensPresenceDialog(data: string): boolean {
  const match = SPACE_PRESENCE_DATA.exec(data);
  if (match === null || match[1] === 's') return false;
  return match[1] === 'l' || ASKS_TIME.has(match[2] as SpacePresenceKind);
}
