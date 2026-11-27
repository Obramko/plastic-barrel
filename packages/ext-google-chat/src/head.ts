import {
  buttonData,
  dayText,
  dayTitle,
  endTime,
  GOING,
  type GroupSettings,
  type Language,
  NOT_GOING,
  type PrinterStatus,
  statusText,
  text,
  type VisitForecast,
} from '@plastic-barrel/channel-kit';
import { cardButton } from './cards.ts';
import type { CardWidget, ChatMessage } from './chat-types.ts';

/** A printer as the head message reads it from `GET /api/printers`. */
export interface DayPrinter extends PrinterStatus {
  id: string;
  name: string;
  location: { id: string };
}

/** A person who works at one of the space's locations, on the day of the thread. */
export interface DayPerson {
  userId: string;
  username: string;
  /** When they are there that day, earliest first. */
  stretches: Array<{ from: string; to: string }>;
  /** The breaks that cut those stretches. */
  breaks: Array<{ from: string; to: string }>;
  /** Their week has hours that day, but they said they will not come, or have the day off. */
  away: boolean;
}

/** Everything the head message of a day thread is made from, read at one moment. */
export interface DaySnapshot {
  language: Language;
  /** The zone the space writes times in: the farm's. */
  timeZone: string;
  /** The local date of the thread, `YYYY-MM-DD`. */
  date: string;
  parts: GroupSettings['headParts'];
  /** Whether the farm has several locations, so a visit names its own. */
  several: boolean;
  /** The locations the space follows: one, or every location of the farm. */
  locations: Array<{ id: string; name: string }>;
  forecast: VisitForecast | null;
  /** Who said they are on their way, by location. */
  onMyWay: Array<{ locationId: string; userId: string | null; username: string }>;
  /** Visits of the day that are over, as instants. */
  past: string[];
  /** Who works there that day; null when it could not be read. */
  people: DayPerson[] | null;
  printers: DayPrinter[];
  /** Each person's own id in Google Chat (`users/{id}`), by user id, for a mention. */
  actors: ReadonlyMap<string, string>;
}

type Visit = VisitForecast['locations'][number]['visits'][number];

/** The next visit at the space's locations, by the forecast: the soonest one with printers. */
export function nextVisit(snapshot: DaySnapshot): Visit | null {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const visits = (snapshot.forecast?.locations ?? [])
    .filter((location) => followed.has(location.locationId))
    .flatMap((location) => location.visits)
    .filter((visit) => visit.printers.length > 0)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return visits[0] ?? null;
}

/** Text for a card, where `<`, `>` and `&` would read as markup. */
function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** "14:00" in the zone; a time on another day also names the day. */
function timeOf(snapshot: DaySnapshot, at: string): string {
  const midday = `${snapshot.date}T12:00:00Z`;
  return endTime(snapshot.language, snapshot.timeZone, at, midday);
}

/** The local date of an instant in the zone, `YYYY-MM-DD`. */
function dateOf(at: string, zone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, dateStyle: 'short' }).format(
    Date.parse(at),
  );
}

/** A person as the space names them: a mention when their direct message is linked, else by name. */
function personOf(snapshot: DaySnapshot, userId: string | null, username: string): string {
  const actor = userId === null ? undefined : snapshot.actors.get(userId);
  return actor === undefined ? escapeHtml(username) : `<${actor}>`;
}

/** "When to go": the next visit, what to do there and who is going, or that none is needed. */
function whenToGo(snapshot: DaySnapshot, now: Date): CardWidget[] {
  const texts = dayText(snapshot.language);
  const visit = nextVisit(snapshot);
  if (visit === null) return [{ textParagraph: { text: `<b>${texts.noNeed}</b>` } }];
  const names = new Map(snapshot.printers.map((printer) => [printer.id, printer.name]));
  const named = (action: Visit['printers'][number]['action']) =>
    visit.printers
      .filter((printer) => printer.action === action)
      .map((printer) => escapeHtml(names.get(printer.printerId) ?? '?'))
      .join(', ');
  const location = snapshot.several
    ? escapeHtml(snapshot.locations.find((place) => place.id === visit.locationId)?.name ?? '')
    : null;
  const head =
    Date.parse(visit.at) <= now.getTime()
      ? texts.visitNow(location)
      : texts.nextVisit(timeOf(snapshot, visit.at), location);
  const tasks = [
    ...(named('clear') === '' ? [] : [texts.clear(named('clear'))]),
    ...(named('spool_change') === '' ? [] : [texts.spool(named('spool_change'))]),
    ...(named('look') === '' ? [] : [texts.look(named('look'))]),
  ];
  const way = snapshot.onMyWay.find((one) => one.locationId === visit.locationId);
  const lines = [
    `<b>${head}</b>`,
    ...(tasks.length === 0 ? [] : [tasks.join(' · ')]),
    ...(way === undefined ? [] : [texts.going(personOf(snapshot, way.userId, way.username))]),
  ];
  const buttons = text(snapshot.language);
  return [
    { textParagraph: { text: lines.join('<br>') } },
    {
      buttonList: {
        buttons: [
          cardButton({ text: buttons.goingButton, data: buttonData(GOING, visit.locationId) }),
          cardButton({
            text: buttons.notGoingButton,
            data: buttonData(NOT_GOING, visit.locationId),
          }),
        ],
      },
    },
  ];
}

/** "Visits today": the day's visit times, the ones over struck through, the next one in bold. */
function visitsToday(snapshot: DaySnapshot): CardWidget[] {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const next = nextVisit(snapshot);
  const planned = (snapshot.forecast?.locations ?? [])
    .filter((location) => followed.has(location.locationId))
    .flatMap((location) => location.visits)
    .filter((visit) => visit.printers.length > 0)
    .map((visit) => visit.at)
    .filter((at) => dateOf(at, snapshot.timeZone) === snapshot.date || at === next?.at);
  const times = new Map<string, { at: number; kind: 'past' | 'next' | 'later' }>();
  for (const at of snapshot.past) {
    times.set(timeOf(snapshot, at), { at: Date.parse(at), kind: 'past' });
  }
  for (const at of planned) {
    const kind = at === next?.at ? 'next' : 'later';
    times.set(timeOf(snapshot, at), { at: Date.parse(at), kind });
  }
  if (times.size === 0) {
    return [{ textParagraph: { text: dayText(snapshot.language).noVisits } }];
  }
  const shown = [...times]
    .sort(([, a], [, b]) => a.at - b.at)
    .map(([time, { kind }]) =>
      kind === 'past' ? `<s>${time}</s>` : kind === 'next' ? `<b>${time}</b>` : time,
    );
  return [{ textParagraph: { text: shown.join('  ') } }];
}

/** "Who will be there": one line a person, with their hours and breaks, or that they will not come. */
function whoWillBeThere(snapshot: DaySnapshot): CardWidget[] {
  const texts = dayText(snapshot.language);
  const people = snapshot.people ?? [];
  const coming = people
    .filter((person) => person.stretches.length > 0)
    .sort(
      (a, b) => Date.parse(a.stretches[0]?.from ?? '') - Date.parse(b.stretches[0]?.from ?? ''),
    );
  const away = people
    .filter((person) => person.stretches.length === 0 && person.away)
    .sort((a, b) => a.username.localeCompare(b.username));
  const span = (stretch: { from: string; to: string }) =>
    texts.span(timeOf(snapshot, stretch.from), timeOf(snapshot, stretch.to));
  const lines = [
    ...coming.map((person) => {
      const hours = person.stretches.map(span).join(', ');
      const breaks = person.breaks.map((one) =>
        texts.onBreak(timeOf(snapshot, one.from), timeOf(snapshot, one.to)),
      );
      return `${personOf(snapshot, person.userId, person.username)} ${[hours, ...breaks].join(', ')}`;
    }),
    ...away.map(
      (person) => `${personOf(snapshot, person.userId, person.username)} ${texts.notComing}`,
    ),
  ];
  return [{ textParagraph: { text: lines.length === 0 ? texts.nobody : lines.join('<br>') } }];
}

/**
 * "Farm now": the printers by state, as `/status` counts them, and the ones in trouble by name. A
 * printer out of service is being repaired on purpose, so its error names no problem.
 */
function farmNow(snapshot: DaySnapshot, now: Date): CardWidget[] {
  const followed = new Set(snapshot.locations.map((location) => location.id));
  const printers = snapshot.printers.filter((printer) => followed.has(printer.location.id));
  const counts = escapeHtml(
    statusText(snapshot.language, snapshot.timeZone, printers, now.toISOString()),
  );
  const trouble = printers
    .filter((printer) => printer.state === 'error' && printer.mode !== 'out_of_service')
    .map((printer) => escapeHtml(printer.name));
  const problems =
    trouble.length === 0
      ? ''
      : `<br><font color="#d93025">${dayText(snapshot.language).problems(trouble.join(', '))}</font>`;
  return [{ textParagraph: { text: `${counts}${problems}` } }];
}

/**
 * The head message of a space's day thread (Google spec 8.2), from what the farm said at `now`:
 * when to go, today's visits, who will be there and the farm now, top to bottom, leaving out the
 * parts the space's settings turn off. Its text is the date alone: the head is edited all day, and
 * mentions ring only in the text of a new message (Google spec 1.9), so they stay in the card.
 * `extra` adds widgets under a part, such as the presence buttons under "Who will be there".
 */
export function headMessage(
  snapshot: DaySnapshot,
  now: Date,
  extra: Partial<Record<GroupSettings['headParts'][number], CardWidget[]>> = {},
): ChatMessage {
  const texts = dayText(snapshot.language);
  const title = dayTitle(snapshot.language, snapshot.date);
  const parts = {
    when_to_go: { header: texts.whenToGo, widgets: () => whenToGo(snapshot, now) },
    visits_today: { header: texts.visitsToday, widgets: () => visitsToday(snapshot) },
    who_will_be_there: { header: texts.whoWillBeThere, widgets: () => whoWillBeThere(snapshot) },
    farm_now: { header: texts.farmNow, widgets: () => farmNow(snapshot, now) },
  } as const;
  const order = ['when_to_go', 'visits_today', 'who_will_be_there', 'farm_now'] as const;
  const sections = order
    .filter((part) => snapshot.parts.includes(part))
    .map((part) => ({
      header: parts[part].header,
      widgets: [...parts[part].widgets(), ...(extra[part] ?? [])],
    }));
  return {
    text: title,
    cardsV2: [
      {
        cardId: 'day',
        card: {
          header: { title, subtitle: texts.subtitle },
          sections:
            sections.length === 0 ? [{ widgets: [{ textParagraph: { text: title } }] }] : sections,
        },
      },
    ],
  };
}

/**
 * The visit times a head message showed, read back from its card as `HH:MM`: the ones struck
 * through as over, and the one in bold as next.
 */
export function shownTimes(message: ChatMessage): { struck: string[]; next: string | null } {
  const texts =
    message.cardsV2?.flatMap((card) =>
      card.card.sections.flatMap((section) =>
        section.widgets.flatMap((widget) =>
          'textParagraph' in widget ? [widget.textParagraph.text] : [],
        ),
      ),
    ) ?? [];
  const all = texts.join(' ');
  const struck = [...all.matchAll(/<s>(\d{2}:\d{2})<\/s>/g)].map((match) => match[1] ?? '');
  const next = /<b>(\d{2}:\d{2})<\/b>/.exec(all)?.[1] ?? null;
  return { struck, next };
}
