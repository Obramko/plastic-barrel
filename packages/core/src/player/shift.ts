/**
 * The queue condition "who is on shift" (queue who is on shift spec): which people are at the
 * location when a plate can be taken off.
 */

/** The four lines of the condition, in the order of the queue dialog. */
export const SHIFT_LINES = ['only', 'notOnly', 'someOf', 'noneOf'] as const;

export type ShiftLine = (typeof SHIFT_LINES)[number];

/** The people of each line, by user id; an empty list turns its line off. */
export type QueueShift = Record<ShiftLine, string[]>;

/** One stretch of presence at a location: a person's, or the location's working hours (null). */
export interface PersonStretch {
  userId: string | null;
  from: Date;
  to: Date;
}

/** Who clears a plate: the people there at the moment, and whether working hours cover it. */
export interface Here {
  /** The moment they are there: the plate's, or the start of the next presence; null when none. */
  at: Date | null;
  /** Their user ids, sorted. */
  userIds: string[];
  /** Whether the location's working hours, which stand for nobody in particular, cover the moment. */
  unnamed: boolean;
}

/** A line of who is on shift that a plate fails, and who is there then (queue who is on shift spec). */
export interface ShiftMiss extends Here {
  line: ShiftLine;
  /** When the plate can be taken off. */
  readyAt: Date;
}

/** Whether a queue has a filled line. */
export function shiftOn(shift: QueueShift | undefined): shift is QueueShift {
  return shift !== undefined && SHIFT_LINES.some((line) => shift[line].length > 0);
}

/**
 * Who is at the location at `moment`: everyone whose presence holds it; when nobody is there, the
 * people at the start of the next stretch of presence, since they clear the plate.
 */
export function hereAt(people: readonly PersonStretch[], moment: Date): Here {
  const covers = (time: number) =>
    people.filter((stretch) => stretch.from.getTime() <= time && time < stretch.to.getTime());
  let at = moment.getTime();
  let present = covers(at);
  if (present.length === 0) {
    const next = people
      .map((stretch) => stretch.from.getTime())
      .filter((from) => from > at)
      .sort((a, b) => a - b)[0];
    if (next === undefined) return { at: null, userIds: [], unnamed: false };
    at = next;
    present = covers(at);
  }
  const userIds = [
    ...new Set(present.flatMap((stretch) => (stretch.userId === null ? [] : [stretch.userId]))),
  ].sort();
  return { at: new Date(at), userIds, unnamed: present.some((stretch) => stretch.userId === null) };
}

/** Whether a filled line holds for the people `here`. */
export function lineHolds(line: ShiftLine, listed: readonly string[], here: Here): boolean {
  const named = (userId: string) => listed.includes(userId);
  switch (line) {
    case 'only':
      return here.userIds.length > 0 && !here.unnamed && here.userIds.every(named);
    case 'notOnly':
      return here.unnamed || here.userIds.some((userId) => !named(userId));
    case 'someOf':
      return here.userIds.some(named);
    case 'noneOf':
      return !here.userIds.some(named);
  }
}

/** The first filled line that does not hold for the people `here`, in the dialog's order; null when all hold. */
export function shiftFailure(shift: QueueShift, here: Here): ShiftLine | null {
  for (const line of SHIFT_LINES) {
    const listed = shift[line];
    if (listed.length > 0 && !lineHolds(line, listed, here)) return line;
  }
  return null;
}
