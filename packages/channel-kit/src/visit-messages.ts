import type { createPlasticBarrelClient, paths } from '@plastic-barrel/sdk';
import {
  type Answer,
  type ButtonRow,
  type Control,
  type ControlHost,
  controlRows,
  type Done,
} from './controls.ts';
import type { Apologies } from './farewells.ts';
import { type ChannelLink, type LinkCache, pressParams } from './links.ts';
import {
  apologyText,
  endTime,
  type Language,
  notificationLine,
  printerCount,
  text,
} from './messages.ts';
import type { ChannelRecord, MessageRef } from './record.ts';

type Client = ReturnType<typeof createPlasticBarrelClient>;

/** What the core says a chat should show about a visit (`GET /api/channel-links/visit-messages`). */
export type VisitMessageItem =
  paths['/api/channel-links/visit-messages']['get']['responses'][200]['content']['application/json'][number];

/** The answers a visit message's buttons give, by the letter their data carries. */
const ANSWERS = {
  g: 'going',
  n: 'not_going',
  p: 'postpone',
  w: 'going_now',
  d: 'decline',
} as const;
type Letter = keyof typeof ANSWERS;
export type VisitAnswer = (typeof ANSWERS)[Letter];

/**
 * The callback data of a visit message's answer: `pb:v:`, a letter and the location id, 43 bytes
 * with a UUID, within Telegram's limit of 64.
 */
export function visitButtonData(answer: VisitAnswer, locationId: string): string {
  const letter = (Object.keys(ANSWERS) as Letter[]).find((key) => ANSWERS[key] === answer);
  return `pb:v:${letter}:${locationId}`;
}

/** Matches the data of a visit message's answer; group 1 is the letter, group 2 the location. */
export const VISIT_DATA = /^pb:v:([gnpwd]):(.+)$/;

/** The answer a press carries, from data `VISIT_DATA` matched; null for a letter it does not know. */
export function visitAnswerOf(letter: string): VisitAnswer | null {
  return (ANSWERS as Record<string, VisitAnswer>)[letter] ?? null;
}

/** Spools and prints as a Ukrainian count after "замінено" or "продовжено" takes them. */
const SPOOLS_UK: Record<Intl.LDMLPluralRule, string> = {
  zero: 'котушок',
  one: 'котушку',
  two: 'котушки',
  few: 'котушки',
  many: 'котушок',
  other: 'котушки',
};
const PRINTS_UK: Record<Intl.LDMLPluralRule, string> = {
  zero: 'друків',
  one: 'друк',
  two: 'друки',
  few: 'друки',
  many: 'друків',
  other: 'друку',
};
const ukPlural = (count: number) => new Intl.PluralRules('uk').select(count);

const TEXTS = {
  en: {
    planned: (at: string, list: string, count: string) => `Visit at ${at}: ${list} (${count})`,
    plannedAbout: (at: string, list: string, count: string) =>
      `Visit around ${at}: ${list} (${count})`,
    runsOutBefore: (list: string) => `The spool runs out before that: ${list}`,
    runsOutAround: (name: string, at: string) => `${name} around ${at}`,
    runsOutAnyMoment: (name: string) => `${name}: the spool runs out any moment`,
    timeToGo: (list: string, count: string) => `Time to go: ${list} (${count})`,
    nobodyGoing: (list: string) => `Nobody is going: ${list}`,
    youOnTheWay: (list: string) => `You are on the way: ${list}`,
    onTheWay: (name: string, since: string, list: string) =>
      `${name} is on the way (since ${since}): ${list}`,
    youGo: (at: string, list: string) => `You go at ${at}: ${list}`,
    goes: (name: string, at: string, list: string) => `${name} goes at ${at}: ${list}`,
    done: (at: string, did: string[]) =>
      did.length === 0 ? `Visit done at ${at}` : `Visit done at ${at}: ${did.join(', ')}`,
    cleared: (printers: string) => `${printers} cleared`,
    spoolsReplaced: (count: number) => `${count} ${count === 1 ? 'spool' : 'spools'} replaced`,
    checked: (printers: string) => `${printers} checked`,
    resumed: (count: number) => `${count} ${count === 1 ? 'print' : 'prints'} resumed`,
    noNeedToGo: (name: string, since: string) =>
      `${name} is on the way (since ${since}), no need to go.`,
    spool: (list: string) => `Change the spool: ${list}`,
    look: (list: string) => `Look at: ${list}`,
    check: (list: string) => `Check: ${list}`,
    next: (at: string, list: string) => `Next visit at ${at}: ${list}`,
    heating: (name: string, targetC: number) => `${name} (nozzle heating to ${targetC} °C)`,
    take: (filament: string, spools: number) =>
      `Take: ${filament}, ${spools} ${spools === 1 ? 'spool' : 'spools'}`,
    noRepeat: (list: string) => `“Cleared, repeat” will not work: ${list}`,
    obstacle: {
      spool_unknown: 'no spool known',
      not_on_list: 'the plate’s profile is not on its list',
      colour_refused: 'the order refuses the colour',
      no_version: 'no plate version',
      several_tools: 'spools to pick by hand',
    },
    changeFirst: (name: string, stops: string, until: string | null) =>
      until === null
        ? `${name}: change the spool before the repeat, or it stops at ${stops} and waits for a person`
        : `${name}: change the spool before the repeat, or it stops at ${stops} and waits until ${until}`,
    usesUp: (name: string, from: string, to: string) =>
      `${name}: the repeat uses the spool up; it runs out between ${from} and ${to}`,
    more: (count: number) => `and ${count} more`,
    going: 'I’m going',
    notGoing: 'Not going',
    postpone: 'I’ll go on the next one',
    goingNow: 'Going now',
    postponed: 'You go on the next one; nobody else is called meanwhile.',
    declined: 'Noted: you are not going to this visit.',
    noCall: 'This visit no longer calls anyone.',
    cannotPostpone: 'This visit cannot be put off: no printer follows soon enough.',
    hello: { morning: 'Good morning.', afternoon: 'Good afternoon.', evening: 'Good evening.' },
    nothingHappened: 'Nothing happened while nobody was here.',
    whileNobody: 'While nobody was here:',
  },
  uk: {
    planned: (at: string, list: string, count: string) => `Обхід о ${at}: ${list} (${count})`,
    plannedAbout: (at: string, list: string, count: string) =>
      `Обхід близько ${at}: ${list} (${count})`,
    runsOutBefore: (list: string) => `Котушка закінчиться раніше: ${list}`,
    runsOutAround: (name: string, at: string) => `${name} близько ${at}`,
    runsOutAnyMoment: (name: string) => `${name}: котушка закінчиться будь-якої миті`,
    timeToGo: (list: string, count: string) => `Пора йти: ${list} (${count})`,
    nobodyGoing: (list: string) => `Ніхто не йде: ${list}`,
    youOnTheWay: (list: string) => `Ви в дорозі: ${list}`,
    onTheWay: (name: string, since: string, list: string) =>
      `${name} уже в дорозі (з ${since}): ${list}`,
    youGo: (at: string, list: string) => `Ви йдете о ${at}: ${list}`,
    goes: (name: string, at: string, list: string) => `${name} іде о ${at}: ${list}`,
    done: (at: string, did: string[]) =>
      did.length === 0 ? `Обхід завершено о ${at}` : `Обхід завершено о ${at}: ${did.join(', ')}`,
    cleared: (printers: string) => `знято ${printers}`,
    spoolsReplaced: (count: number) => `замінено ${count} ${SPOOLS_UK[ukPlural(count)]}`,
    checked: (printers: string) => `перевірено ${printers}`,
    resumed: (count: number) => `продовжено ${count} ${PRINTS_UK[ukPlural(count)]}`,
    noNeedToGo: (name: string, since: string) => `${name} уже в дорозі (з ${since}), йти не треба.`,
    spool: (list: string) => `Замініть котушку: ${list}`,
    look: (list: string) => `Погляньте на: ${list}`,
    check: (list: string) => `Перевірте: ${list}`,
    next: (at: string, list: string) => `Наступний обхід о ${at}: ${list}`,
    heating: (name: string, targetC: number) => `${name} (сопло гріється до ${targetC} °C)`,
    take: (filament: string, spools: number) => `Взяти: ${filament}, котушок: ${spools}`,
    noRepeat: (list: string) => `«Знято, повторити» не спрацює: ${list}`,
    obstacle: {
      spool_unknown: 'котушка невідома',
      not_on_list: 'профілю плити немає в його списку',
      colour_refused: 'замовлення не бере цей колір',
      no_version: 'немає версії плити',
      several_tools: 'котушки обирають вручну',
    },
    changeFirst: (name: string, stops: string, until: string | null) =>
      until === null
        ? `${name}: замініть котушку перед повтором, інакше друк зупиниться о ${stops} і чекатиме на людину`
        : `${name}: замініть котушку перед повтором, інакше друк зупиниться о ${stops} і чекатиме до ${until}`,
    usesUp: (name: string, from: string, to: string) =>
      `${name}: повтор використає котушку до кінця; вона закінчиться між ${from} і ${to}`,
    more: (count: number) => `і ще ${count}`,
    going: 'Я йду',
    notGoing: 'Не йду',
    postpone: 'Піду на наступний',
    goingNow: 'Іду зараз',
    postponed: 'Ви підете на наступний обхід; нікого іншого тим часом не кличуть.',
    declined: 'Записано: на цей обхід ви не йдете.',
    noCall: 'Цей обхід уже нікого не кличе.',
    cannotPostpone: 'Цей обхід не можна відкласти: жоден принтер не звільняється досить скоро.',
    hello: { morning: 'Доброго ранку.', afternoon: 'Добрий день.', evening: 'Добрий вечір.' },
    nothingHappened: 'Поки нікого не було, нічого не сталося.',
    whileNobody: 'Поки нікого не було:',
  },
} as const;

/** At most this many printers are named; the rest are counted. */
const MAX_NAMES = 8;

function names(language: Language, list: readonly string[]): string {
  const shown = list.slice(0, MAX_NAMES).join(', ');
  const more = list.length - MAX_NAMES;
  return more > 0 ? `${shown} ${TEXTS[language].more(more)}` : shown;
}

/** "10:50" in the chat's time zone. */
function clock(language: Language, timeZone: string, at: string): string {
  return endTime(language, timeZone, at, at);
}

/** The text of a visit message (notifications design 5.1, 5.3, 5.6). */
export function visitMessageText(item: VisitMessageItem): string {
  const language = item.language;
  const texts = TEXTS[language];
  const time = (at: string) => clock(language, item.timeZone, at);
  const all = item.printers.map((printer) => printer.name);
  const list = names(language, all);
  const count = printerCount(language, all.length);
  const way = item.onMyWay;
  let head: string;
  switch (item.state) {
    case 'planned':
      head = (item.about ? texts.plannedAbout : texts.planned)(
        item.at === null ? '' : time(item.at),
        list,
        count,
      );
      break;
    case 'time_to_go':
      head = texts.timeToGo(list, count);
      break;
    case 'nobody_going':
      head = texts.nobodyGoing(list);
      break;
    case 'on_the_way':
      head = item.you
        ? texts.youOnTheWay(list)
        : texts.onTheWay(way?.username ?? '', way === null ? '' : time(way.since), list);
      break;
    case 'postponed':
      head = item.you
        ? texts.youGo(item.at === null ? '' : time(item.at), list)
        : texts.goes(way?.username ?? '', item.at === null ? '' : time(item.at), list);
      break;
    default:
      head = texts.done(item.doneAt === null ? '' : time(item.doneAt), [
        ...(item.cleared > 0 ? [texts.cleared(printerCount(language, item.cleared))] : []),
        ...(item.spoolsReplaced > 0 ? [texts.spoolsReplaced(item.spoolsReplaced)] : []),
        ...(item.checked > 0 ? [texts.checked(printerCount(language, item.checked))] : []),
        ...(item.resumed > 0 ? [texts.resumed(item.resumed)] : []),
      ]);
  }
  const prefix = item.severalLocations ? `${item.location.name}. ` : '';
  if (item.state === 'done') return `${prefix}${head}`;
  const greeting = item.greeting;
  // A nozzle the farm heats for the person on the way is said beside its printer (preparation spec 5).
  const by = (action: string) =>
    item.printers
      .filter((printer) => printer.action === action)
      .map((printer) =>
        printer.nozzleC === null ? printer.name : texts.heating(printer.name, printer.nozzleC),
      );
  // Spools that will likely run out beside the visit (spool runout warning design).
  const runouts = [
    ...item.runouts.flatMap(({ printer, at }) =>
      at === null ? [texts.runsOutAnyMoment(printer.name)] : [],
    ),
    ...(item.runouts.some(({ at }) => at !== null)
      ? [
          texts.runsOutBefore(
            names(
              language,
              item.runouts.flatMap(({ printer, at }) =>
                at === null ? [] : [texts.runsOutAround(printer.name, time(at))],
              ),
            ),
          ),
        ]
      : []),
  ];
  // With no visit planned and no greeting the message is about those spools alone.
  const visitless = item.state === 'planned' && item.at === null && greeting === null;
  const lines = [`${prefix}${visitless ? (runouts.shift() ?? head) : head}`];
  if (greeting !== null) {
    // The greeting comes first (notifications design 5.8): with a call, on the call's line; with
    // the planned visit, on a line of its own, and alone when no visit is planned.
    const hello = texts.hello[greeting.head];
    const block = greeting.whileNobody.map(
      (line) =>
        `${time(line.at)} ${notificationLine(language, line.kind, line.printers.join(', '), line.reason, null, null, null, line.detail)}`,
    );
    const said = [
      ...(greeting.nothingHappened ? [texts.nothingHappened] : []),
      ...(block.length > 0 ? [texts.whileNobody, ...block] : []),
    ];
    if (item.state === 'planned') {
      const first = [hello, ...(greeting.nothingHappened ? [texts.nothingHappened] : [])].join(' ');
      lines.splice(
        0,
        1,
        `${prefix}${first}`,
        ...(block.length > 0 ? [texts.whileNobody, ...block] : []),
        ...(item.at === null ? [] : [head]),
      );
    } else {
      lines.splice(0, 1, `${prefix}${hello} ${head}`, ...said);
    }
  }
  lines.push(...runouts);
  const spool = by('spool_change');
  if (spool.length > 0) lines.push(texts.spool(names(language, spool)));
  const look = by('look');
  if (look.length > 0) lines.push(texts.look(names(language, look)));
  const check = by('check');
  if (check.length > 0) lines.push(texts.check(names(language, check)));
  if (item.next !== null && item.state !== 'postponed') {
    lines.push(
      texts.next(
        time(item.next.at),
        names(
          language,
          item.next.printers.map((p) => p.name),
        ),
      ),
    );
  }
  // Where "Cleared, repeat" will not work, and the advice for a spool that may run short (5.6).
  const obstacles = item.repeatObstacles.map(
    ({ printer, reasons, tools = [] }) =>
      `${printer.name} (${[
        ...reasons
          .filter((reason) => tools.every((head) => !head.reasons.includes(reason)))
          .map((reason) => texts.obstacle[reason]),
        ...tools.map(
          (head) =>
            `T${head.tool}: ${head.reasons.map((reason) => texts.obstacle[reason]).join(', ')}`,
        ),
      ].join(', ')})`,
  );
  if (obstacles.length > 0) lines.push(texts.noRepeat(obstacles.join(', ')));
  for (const line of item.runoutAdvice) {
    lines.push(
      line.advice === 'change_now'
        ? texts.changeFirst(
            line.printer.name,
            time(line.from),
            line.waitsUntil === null ? null : time(line.waitsUntil),
          )
        : texts.usesUp(line.printer.name, time(line.from), time(line.to)),
    );
  }
  for (const take of item.take) lines.push(texts.take(take.filament, take.spools));
  return lines.join('\n');
}

/** The text of a visit message, opened with the apology after a farewell when `sorry` (5.8). */
function withSorry(sorry: boolean, item: VisitMessageItem): string {
  const body = visitMessageText(item);
  return sorry ? `${apologyText(item.language)}\n${body}` : body;
}

/** The "no need to go" message of 5.5. */
export function noNeedToGoText(item: VisitMessageItem): string {
  const way = item.onMyWay;
  return TEXTS[item.language].noNeedToGo(
    way?.username ?? '',
    way === null ? '' : clock(item.language, item.timeZone, way.since),
  );
}

/**
 * The clearing buttons of a printer the person on the way can clear, by its waiting run; without
 * "Cleared, repeat" for a printer in `farmStarts`, whose next print the farm starts itself.
 */
function controlsOf(
  item: VisitMessageItem,
  link: ChannelLink,
  farmStarts: ReadonlySet<string>,
): Control[] {
  if (!item.buttons.includes('clear')) return [];
  const may = link.chatKind === 'group' || link.permissions.includes('prints.start');
  return item.printers.flatMap((printer) =>
    printer.runId === null
      ? []
      : [
          {
            kind: 'clear' as const,
            id: printer.runId,
            eventId: printer.id,
            printerName: printer.name,
            repeat: may && !farmStarts.has(printer.id),
            open: null,
          },
        ],
  );
}

/** The rows of buttons under a visit message: the answers, then the clearing buttons. */
export function visitRows(
  item: VisitMessageItem,
  controls: readonly Control[] = [],
  finished: ReadonlySet<string> = new Set(),
): ButtonRow[] {
  const texts = TEXTS[item.language];
  const location = item.location.id;
  const rows: ButtonRow[] = [];
  const answer = (button: string, label: string, data: VisitAnswer) =>
    item.buttons.includes(button as VisitMessageItem['buttons'][number])
      ? [{ text: label, data: visitButtonData(data, location) }]
      : [];
  const first = [
    ...answer('going', texts.going, 'going'),
    ...answer('going_now', texts.goingNow, 'going_now'),
    ...answer('postpone', texts.postpone, 'postpone'),
  ];
  if (first.length > 0) rows.push(first);
  for (const control of controls) {
    if (!finished.has(control.id)) rows.push(...controlRows(item.language, control, true));
  }
  const last = [
    ...answer('decline', texts.notGoing, 'decline'),
    ...answer('not_going', texts.notGoing, 'not_going'),
  ];
  if (last.length > 0) rows.push(last);
  return rows;
}

/** `Ref` is how the channel knows a message: a number in Telegram, a name in Google Chat. */
export interface VisitMessagesOptions<Ref extends MessageRef = number> {
  client: Client;
  /** The channel the chats are in, such as `telegram`. */
  channel: string;
  links: LinkCache;
  /** Sends a new message; `ring` false asks for no sound. Throws the channel's error on failure. */
  send: (address: string, text: string, rows: ButtonRow[], ring: boolean) => Promise<Ref>;
  edit: (address: string, ref: Ref, text: string, rows: ButtonRow[]) => Promise<unknown>;
  remove: (address: string, ref: Ref) => Promise<unknown>;
  /** Whether an edit failed because the message can never be edited again. */
  cannotEdit?: (error: unknown) => boolean;
  /**
   * Whether the channel can send a new message to the chat without a sound. A chat where it
   * cannot, such as a Google Chat direct message, gets no message until it is called: the planned
   * visit would ring (notifications plan R30). True when left out.
   */
  sendsSilently?: (link: ChannelLink) => boolean;
  /** Whether the channel shows visits to this chat in its own way, such as a day thread. */
  skips?: (link: ChannelLink) => boolean;
  /** How a message ref the record kept reads back as the channel's own; `Number` by default. */
  refOf?: (recorded: string) => Ref;
  pollMs?: number;
  record?: ChannelRecord;
  /** Who is owed an apology after a farewell: the first call that rings for them says sorry. */
  apologies?: Apologies;
  /**
   * The printers whose next print the farm starts itself (clear-to-repair spec 10): their clearing
   * buttons leave "Cleared, repeat" out. Without it, or when it fails, the repeat stays.
   */
  farmStartsNext?: () => Promise<ReadonlySet<string>>;
  onError?: (error: unknown) => void;
}

/** The message a chat holds about a location's visit. */
interface Held<Ref extends MessageRef> {
  ref: Ref;
  /** The call it is about; null for a planned visit; `restored` after a restart. */
  callId: string | null;
  state: VisitMessageItem['state'];
  /** Whether it rang for its call. */
  rang: boolean;
  /** What it shows now, so an unchanged message is not edited again. */
  shown: string;
  /** The "no need to go" message went out for its call. */
  toldNoNeed: boolean;
  item: VisitMessageItem;
  controls: Control[];
  /** The plates cleared from its buttons, by run id. */
  finished: Set<string>;
  /** It opened with the apology after a farewell, which it keeps while it lasts (5.8). */
  sorry: boolean;
  /** It has shown a greeting; null when not known, after a restart. */
  greeted: boolean | null;
}

const RESTORED = 'restored';

/**
 * One message per chat and visit (notifications design 5, ADR 0020). It polls the core's feed and
 * keeps, per chat and location, the message about the current visit: the planned visit without a
 * sound, then the call. A call that rings is a new message with a sound and the planned message is
 * removed; every other change is an edit without a sound. A finished visit's message is edited to
 * say so, and again when the farm corrects what the visit did. A chat that was called and did not
 * answer gets one new message when someone else does. After a restart it edits the messages the
 * record kept.
 */
export class VisitMessages<Ref extends MessageRef = number> implements ControlHost {
  readonly #options: VisitMessagesOptions<Ref>;
  readonly #held = new Map<string, Held<Ref>>();
  /** The messages of finished visits still in the feed, by the same key. */
  readonly #finished = new Map<string, Held<Ref>>();
  /** The printers whose next print the farm starts itself, as the last poll read them. */
  #farmStarts: ReadonlySet<string> = new Set();
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #again = false;

  constructor(options: VisitMessagesOptions<Ref>) {
    this.#options = options;
  }

  async start(): Promise<void> {
    await this.#restore();
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), this.#options.pollMs ?? 30_000);
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Polls the feed now; a call while a poll runs runs one more after it. */
  refresh(): Promise<void> {
    if (this.#running !== null) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      try {
        do {
          this.#again = false;
          await this.poll().catch((error: unknown) => this.#options.onError?.(error));
        } while (this.#again);
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  async poll(): Promise<void> {
    const { data, error } = await this.#options.client.GET('/api/channel-links/visit-messages', {
      params: { query: { channel: this.#options.channel } },
    });
    if (data === undefined) throw error ?? new Error('Could not read the visit messages');
    this.#farmStarts = await this.#readFarmStarts(data);
    const byKey = new Map<string, VisitMessageItem[]>();
    for (const item of data) {
      const key = `${item.address}|${item.location.id}`;
      byKey.set(key, [...(byKey.get(key) ?? []), item]);
    }
    for (const key of new Set([...byKey.keys(), ...this.#held.keys()])) {
      try {
        await this.#follow(key, byKey.get(key) ?? []);
      } catch (error) {
        this.#options.onError?.(error);
      }
    }
  }

  /** Asks only when a message holds clearing buttons; a failure keeps the repeat everywhere. */
  async #readFarmStarts(items: readonly VisitMessageItem[]): Promise<ReadonlySet<string>> {
    const clears = items.some(
      (item) => item.buttons.includes('clear') && item.printers.some(({ runId }) => runId !== null),
    );
    if (!clears || this.#options.farmStartsNext === undefined) return new Set();
    try {
      return await this.#options.farmStartsNext();
    } catch (error) {
      this.#options.onError?.(error);
      return new Set();
    }
  }

  async #follow(key: string, items: VisitMessageItem[]): Promise<void> {
    let held = this.#held.get(key);
    const done = items.find(
      (item) =>
        item.state === 'done' &&
        held !== undefined &&
        (held.callId === item.callId || held.callId === RESTORED),
    );
    if (held !== undefined && done !== undefined) {
      await this.#edit(held, done);
      this.#held.delete(key);
      this.#finished.set(key, { ...held, callId: done.callId });
      held = undefined;
    } else {
      await this.#correct(key, items);
    }
    const live = items.find((item) => item.state !== 'done');
    if (live === undefined) {
      if (held?.state === 'planned') await this.#remove(key, held);
      else this.#held.delete(key);
      return;
    }
    const link = await this.#options.links.get(live.address);
    if (link === null || this.#options.skips?.(link) === true) return;
    if (held !== undefined && held.callId === RESTORED && live.callId !== null) {
      held.callId = live.callId;
    }
    if (live.noNeedToGo && held !== undefined && !held.toldNoNeed) {
      held.toldNoNeed = true;
      const ref = await this.#options.send(live.address, noNeedToGoText(live), [], true);
      // A notice of its own, not the visit message, which stays the one the chat holds.
      this.#options.record?.sent(live.address, ref, {
        shelf: 'now',
        printerIds: live.printers.map((printer) => printer.id),
        notificationIds: [],
        rang: true,
      });
    }
    // The chat may know of it already, but one that cannot be told silently is called all the same.
    const ring = live.ring && !(live.alreadyRang && this.#options.sendsSilently?.(link) !== false);
    const sameCall = held !== undefined && (held.callId === live.callId || held.callId === null);
    if (held !== undefined && !sameCall) {
      // A new call replaces the message of the old one, so a chat never holds two (5.1).
      await this.#remove(key, held);
      held = undefined;
    }
    if (held !== undefined && live.greeting !== null && held.greeted === false) {
      // A greeting is a new message: on one sent before the shift, such as a call still open from
      // the day before, the person would never see it (5.8).
      await this.#remove(key, held);
      held = undefined;
    }
    if (held === undefined) {
      // A chat that cannot be told silently still gets its greeting, once a stretch (5.8).
      if (!ring && live.greeting === null && this.#options.sendsSilently?.(link) === false) {
        return;
      }
      await this.#send(key, live, link, ring);
      return;
    }
    if (ring && !held.rang) {
      // A message cannot ring by an edit: "Time to go" is a new one and the planned one goes.
      await this.#remove(key, held);
      await this.#send(key, live, link, ring);
      return;
    }
    held.callId = live.callId;
    held.controls = controlsOf(live, link, this.#farmStarts);
    await this.#edit(held, live);
  }

  /**
   * Brings the message of a finished visit in step with the feed: the farm may record a spool
   * replacement a moment after the visit was done. It is forgotten once the feed drops the visit.
   */
  async #correct(key: string, items: VisitMessageItem[]): Promise<void> {
    const finished = this.#finished.get(key);
    if (finished === undefined) return;
    const done = items.find((item) => item.state === 'done' && item.callId === finished.callId);
    if (done === undefined) {
      this.#finished.delete(key);
      return;
    }
    // A correction that fails must not hold up the next visit; the next poll tries it again.
    await this.#edit(finished, done).catch((error: unknown) => this.#options.onError?.(error));
  }

  async #send(
    key: string,
    item: VisitMessageItem,
    link: ChannelLink,
    ring: boolean,
  ): Promise<void> {
    const controls = controlsOf(item, link, this.#farmStarts);
    const rows = visitRows(item, controls);
    const sorry = item.ring && this.#options.apologies?.take(item.address) === true;
    const body = withSorry(sorry, item);
    const ref = await this.#options.send(item.address, body, rows, ring);
    this.#options.record?.sent(item.address, ref, this.#about(item, ring));
    this.#held.set(key, {
      ref,
      callId: item.callId,
      state: item.state,
      rang: ring,
      shown: JSON.stringify([body, rows]),
      toldNoNeed: false,
      item,
      controls,
      finished: new Set(),
      sorry,
      greeted: item.greeting !== null,
    });
  }

  async #edit(held: Held<Ref>, item: VisitMessageItem): Promise<void> {
    const rows = item.state === 'done' ? [] : visitRows(item, held.controls, held.finished);
    const body = withSorry(held.sorry && item.state !== 'done', item);
    held.item = item;
    held.state = item.state;
    const shown = JSON.stringify([body, rows]);
    if (shown === held.shown) return;
    try {
      await this.#options.edit(item.address, held.ref, body, rows);
      this.#options.record?.edited(item.address, held.ref, {
        state: item.state,
        printerIds: item.printers.map((printer) => printer.id),
      });
      held.shown = shown;
    } catch (error) {
      if (this.#options.cannotEdit?.(error) !== true) throw error;
      // It was deleted or is too old: the chat gets it anew, without a sound.
      const ref = await this.#options.send(item.address, body, rows, false);
      this.#options.record?.sent(item.address, ref, this.#about(item, false));
      held.ref = ref;
      held.shown = shown;
    }
  }

  async #remove(key: string, held: Held<Ref>): Promise<void> {
    this.#held.delete(key);
    try {
      await this.#options.remove(held.item.address, held.ref);
      this.#options.record?.removed(held.item.address, held.ref);
    } catch (error) {
      if (this.#options.cannotEdit?.(error) !== true) this.#options.onError?.(error);
    }
  }

  #about(item: VisitMessageItem, rang: boolean) {
    return {
      shelf: 'visit' as const,
      state: item.state,
      locationId: item.location.id,
      printerIds: item.printers.map((printer) => printer.id),
      notificationIds: [],
      rang,
    };
  }

  /** Takes back the visit messages the record kept, so a restart edits them instead of resending. */
  async #restore(): Promise<void> {
    const recorded = (await this.#options.record?.editable()) ?? [];
    const newest = new Map<string, (typeof recorded)[number]>();
    for (const message of recorded) {
      if (message.shelf !== 'visit' || message.locationId === null || message.state === null) {
        continue;
      }
      // A finished visit's message is not edited again; a farewell is not a visit's message.
      if (message.state === 'done' || message.state === 'farewell') continue;
      const key = `${message.address}|${message.locationId}`;
      const known = newest.get(key);
      if (known === undefined || known.sentAt < message.sentAt) newest.set(key, message);
    }
    for (const [key, message] of newest) {
      if (message.removedAt != null) continue;
      const ref = this.#options.refOf?.(message.ref) ?? (Number(message.ref) as Ref);
      this.#held.set(key, {
        ref,
        callId: message.state === 'planned' ? null : RESTORED,
        state: message.state as VisitMessageItem['state'],
        rang: message.rang,
        // What the chat shows is not known, so the next poll edits it.
        shown: '',
        toldNoNeed: true,
        item: {
          address: message.address,
          language: 'en',
          location: { id: message.locationId },
        } as VisitMessageItem,
        controls: [],
        finished: new Set(),
        sorry: false,
        greeted: null,
      });
    }
  }

  /** Shows `rows` in place of a plate's buttons, such as the rejects stepper; false when unknown. */
  async show(
    address: string,
    messageId: MessageRef,
    id: string,
    rows: ButtonRow[] | null,
  ): Promise<boolean> {
    const held = this.#find(address, messageId);
    const control = held?.controls.find((candidate) => candidate.id === id);
    if (held === undefined || control === undefined) return false;
    control.open = rows;
    await this.#edit(held, held.item);
    return true;
  }

  /** A plate under the message was cleared: its buttons go; the feed drops it at the next poll. */
  async finish(address: string, messageId: MessageRef, id: string, _done: Done): Promise<boolean> {
    const held = this.#find(address, messageId);
    if (held?.controls.some((control) => control.id === id) !== true) return false;
    held.finished.add(id);
    await this.#edit(held, held.item);
    void this.refresh();
    return true;
  }

  #find(address: string, messageId: MessageRef): Held<Ref> | undefined {
    return [...this.#held.values()].find(
      (held) => held.item.address === address && String(held.ref) === String(messageId),
    );
  }
}

/**
 * A press of a visit message's answer for the person who pressed, at the location the button
 * names. "I'm going" and "Not going" (by the person on the way) use the on-my-way routes; the rest
 * the visit's answer route. Resolves to whether it went through and what to tell them.
 */
export async function pressVisit(
  client: Client,
  channel: string,
  chat: ChannelLink,
  sender: ChannelLink,
  answer: VisitAnswer,
  locationId: string,
  onError?: (error: unknown) => void,
): Promise<{ ok: boolean; notice: string }> {
  const texts = text(sender.language);
  const visitTexts = TEXTS[sender.language];
  const by = pressParams(channel, chat, sender, {});
  const query = { ...by.query, locationId };
  const path = by.path;
  let result: Answer;
  try {
    const { response, error } =
      answer === 'going'
        ? await client.POST('/api/channel-links/{channel}/{address}/on-my-way', {
            params: { path, query },
          })
        : answer === 'not_going'
          ? await client.DELETE('/api/channel-links/{channel}/{address}/on-my-way', {
              params: { path, query },
            })
          : await client.POST('/api/channel-links/{channel}/{address}/visit/{answer}', {
              params: {
                path: {
                  ...path,
                  answer:
                    answer === 'postpone'
                      ? 'postpone'
                      : answer === 'going_now'
                        ? 'going-now'
                        : 'decline',
                },
                query,
              },
            });
    result = { ok: response.ok, status: response.status, code: error?.code };
  } catch (error) {
    onError?.(error);
    result = { ok: false, status: 0, code: undefined };
  }
  if (result.ok) {
    const said: Record<VisitAnswer, string> = {
      going: texts.goingAnswer,
      going_now: texts.goingAnswer,
      not_going: texts.notGoingAnswer,
      postpone: visitTexts.postponed,
      decline: visitTexts.declined,
    };
    return { ok: true, notice: said[answer] };
  }
  if (result.status === 403) return { ok: false, notice: texts.cannotOperate };
  const codes: Record<string, string> = {
    link_not_found: texts.notLinked,
    not_on_my_way: texts.notOnYourWay,
    no_visit_planned: texts.noVisit,
    no_call: visitTexts.noCall,
    cannot_postpone: visitTexts.cannotPostpone,
    location_required: texts.locationRequired,
    location_not_found: texts.locationGone,
  };
  return {
    ok: false,
    notice: (result.code === undefined ? undefined : codes[result.code]) ?? texts.apiDown,
  };
}
