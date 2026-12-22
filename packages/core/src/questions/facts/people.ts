import { cutLines, type FactContext, moment, when } from './common.ts';

export interface PeopleInput {
  locations: readonly {
    id: string;
    name: string;
    /** The visits of `GET /api/visits/forecast`; null when they could not be read. */
    visits:
      | readonly {
          at: string;
          userIds: readonly string[];
          printers: readonly { printerId: string; action: string; doneAt: string }[];
        }[]
      | null;
    /** `GET /api/presence` for today and tomorrow. */
    presence: readonly {
      userId: string | null;
      username: string | null;
      from: string;
      to: string;
    }[];
  }[];
  printerNames: ReadonlyMap<string, string>;
  /** Clearing is on hold, so nobody comes. */
  onHold: boolean;
}

const ACTIONS: Record<string, string> = {
  clear: 'clear the plate',
  spool_change: 'change the spool',
  look: 'look at it',
};

/** Who is at the farm and when, and the visits the farm expects. */
export function peopleText(input: PeopleInput, ctx: FactContext): string {
  const names = new Map<string, string>();
  for (const { presence } of input.locations) {
    for (const { userId, username } of presence) {
      if (userId !== null && username !== null) names.set(userId, username);
    }
  }
  // Every line names its location: a long list may leave out the lines around it.
  const lines = input.locations.flatMap(({ name, visits, presence }) => [
    ...(presence.length === 0
      ? [`- at ${name}, nobody is expected today and tomorrow`]
      : presence.map((stretch) => {
          const who =
            stretch.username ??
            (stretch.userId === null ? 'working hours, no person named' : 'someone');
          const here =
            new Date(stretch.from) <= ctx.now && ctx.now < new Date(stretch.to) ? ', here now' : '';
          return `- at ${name}, ${who}: from ${moment(stretch.from, ctx)} to ${when(stretch.to, ctx)}${here}`;
        })),
    ...(visits ?? []).map((visit) => {
      const who = visit.userIds.map((id) => names.get(id) ?? 'someone');
      const what = visit.printers.map(
        ({ printerId, action, doneAt }) =>
          `${input.printerNames.get(printerId) ?? 'a printer'}: ${ACTIONS[action] ?? action}, done by ${moment(doneAt, ctx)}`,
      );
      return `- at ${name}, visit ${when(visit.at, ctx)}${who.length === 0 ? '' : ` by ${who.join(' or ')}`}: ${what.join('; ')}`;
    }),
    ...(visits !== null && visits.length === 0 ? [`- at ${name}, no visit is planned`] : []),
  ]);
  return cutLines(
    input.onHold ? ['Clearing is on hold: nobody comes to clear plates until it ends.'] : [],
    lines,
    ctx.search,
  );
}
