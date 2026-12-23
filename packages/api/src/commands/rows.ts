import type { ColourRule, CommandTexts, Draft, Named, QueuePreset } from '@plastic-barrel/core';
import { commandTexts, LANGUAGES } from '@plastic-barrel/core';
import type { BookOrder, BookPart, BookQueue } from './book.ts';
import { answers, CHOICES_MAX, type Picked, pick, saidIn } from './choose.ts';
import {
  type ActionHandler,
  type Button,
  type CommandContext,
  lacks,
  type Resolution,
  type RunResult,
} from './model.ts';

type RowDraft = Extract<Draft, { action: 'add_to_queue' }>;
type Question =
  | 'part'
  | 'plate'
  | 'printer'
  | 'location'
  | 'queue'
  | 'order'
  | 'meaning'
  | 'count'
  | 'colour'
  | 'material'
  | 'change';

/** What a row will be; null where nothing was said. */
interface RowInput {
  part: Picked | null;
  /** The only plate; null for all that make just the part. */
  plate: Picked | null;
  count: number | null;
  printer: Picked | null;
  location: Picked | null;
  queue: Picked | null;
  /** 'none' for a row outside orders. */
  order: Picked | 'none' | null;
  /** What a number means when the order's count is shared: the limit of this queue. */
  limit: boolean;
  colour: Picked | 'any' | null;
  material: Picked | null;
  /** The question Change… opened. */
  asking: Question | null;
  /** What the card says about where it took things from. */
  forwarded: ('part' | 'plate' | 'count')[];
  fromWords: boolean;
}

/** A row ready for its card. */
interface Row {
  queue: BookQueue;
  part: BookPart;
  plates: { id: string; name: string; yields: Record<string, number> }[];
  targets: Record<string, number | null>;
  order: BookOrder | null;
  left: number;
  rules: Record<string, ColourRule[]>;
  ownColour: boolean;
  /** The row of the same order in this queue, whose limit changes instead. */
  existing: { id: string; cap: number | null } | null;
}

type RowOutcome =
  | { kind: 'added'; rowId: string; queueId: string; label: string; owner: BookQueue['owner'] }
  | {
      kind: 'limited';
      rowId: string;
      queueId: string;
      label: string;
      owner: BookQueue['owner'];
      partId: string;
      before: number | null;
      after: number | null;
    };

const idOf = (picked: Picked | 'none' | 'any' | null): string | null =>
  picked !== null && typeof picked === 'object' && 'id' in picked ? picked.id : null;

const isUnclear = (picked: unknown): picked is Exclude<Picked, { id: string }> =>
  typeof picked === 'object' && picked !== null && !('id' in picked);

/** A preset goes by its name in every language of the app, and by the one a person gave it. */
function queueNames({ name, preset }: BookQueue): string[] {
  const presets =
    preset === null ? [] : LANGUAGES.map((language) => commandTexts(language).presets[preset]);
  return name === null ? presets : [name, ...presets];
}

function queueName(
  queue: { name: string | null; preset: QueuePreset | null },
  texts: CommandTexts,
) {
  return queue.name ?? (queue.preset === null ? '' : texts.presets[queue.preset]);
}

const partsOf = (plate: { yields: Record<string, number> }) =>
  Object.keys(plate.yields).filter((partId) => (plate.yields[partId] ?? 0) > 0);

/** Material names as things to pick from. */
const materialItems = (materials: string[]) => materials.map((name) => ({ id: name, name }));

class Rows {
  readonly #input: RowInput;
  readonly #ctx: CommandContext;

  constructor(input: RowInput, ctx: CommandContext) {
    this.#input = input;
    this.#ctx = ctx;
  }

  get #texts() {
    return this.#ctx.texts.rows;
  }

  /** The open question, the row, or why there is none. */
  async look(): Promise<
    | { key: Question; ask: Resolution }
    | { row: Row }
    | { refused: Extract<Resolution, { kind: 'refuse' }> }
  > {
    const { book, texts, person } = this.#ctx;
    const input = this.#input;
    const onPrinter = input.printer !== null;
    if (!(onPrinter && person.permissions.has('prints.start'))) {
      const refused = lacks(this.#ctx, 'queues.rows');
      if (refused !== null) return { refused };
    }

    const plates = await book.plates();
    if (isUnclear(input.plate)) return this.#which('plate', input.plate, plates);
    const parts = await book.parts();
    if (isUnclear(input.part)) return this.#which('part', input.part, parts);
    const only = plates.find(({ id }) => id === idOf(input.plate));
    const part = parts.find(({ id }) => id === (idOf(input.part) ?? this.#mainPart(only)));
    if (part === undefined) return { refused: { kind: 'refuse', text: texts.movedOn } };
    const makers = plates.filter((plate) => (plate.yields[part.id] ?? 0) > 0);
    // The first plate of a row is the preferred one: the one that makes most at once.
    const pure = makers
      .filter((plate) => partsOf(plate).length === 1)
      .toSorted((a, b) => (b.yields[part.id] ?? 0) - (a.yields[part.id] ?? 0));
    if (makers.length === 0) {
      return { refused: { kind: 'refuse', text: this.#texts.noPlate(part.name) } };
    }
    if (input.asking === 'plate' || (only === undefined && pure.length === 0)) {
      return this.#askPlate(part, makers, pure);
    }
    const variants = only === undefined ? pure : [only];

    const where = await this.#queue();
    if (!('queue' in where)) return where;
    const { queue } = where;

    const orders = (await book.orders('active')).filter((order) => this.#need(order, part.id));
    const needy = orders.filter((order) => (this.#need(order, part.id)?.left ?? 0) > 0);
    if (isUnclear(input.order)) return this.#which('order', input.order, needy);
    if (input.asking === 'order' || (input.order === null && needy.length > 0)) {
      return this.#askOrder(part, needy);
    }
    const order = orders.find(({ id }) => id === idOf(input.order)) ?? null;
    if (order === null && idOf(input.order) !== null) return this.#askOrder(part, needy);
    const need = order === null ? undefined : this.#need(order, part.id);

    if (input.asking === 'count' || (order === null && input.count === null)) {
      return { key: 'count', ask: this.#askCount(part, variants, order) };
    }
    const existing = need?.queues.find(({ queueId }) => queueId === queue.id) ?? null;
    if (order !== null && need !== undefined && !input.limit) {
      const meaning = this.#askMeaning(part, order, queue, need.queues, existing);
      if (meaning !== null) return meaning;
    }

    const colour = await this.#colour(part, order);
    if ('key' in colour) return colour;
    if (input.asking === 'change') return { key: 'change', ask: this.#askChange() };
    return {
      row: {
        queue,
        part,
        plates: variants,
        targets: this.#targets(part.id, variants, order),
        order,
        left: need?.left ?? 0,
        rules: colour.rules,
        ownColour: colour.own,
        existing: existing === null ? null : { id: existing.rowId, cap: existing.cap },
      },
    };
  }

  /** Of a named plate with several parts, the one it makes most of is the one that is counted. */
  #mainPart(plate: { yields: Record<string, number> } | undefined): string | undefined {
    if (plate === undefined) return undefined;
    return partsOf(plate).toSorted((a, b) => (plate.yields[b] ?? 0) - (plate.yields[a] ?? 0))[0];
  }

  #need(order: BookOrder, partId: string) {
    return order.needs.find((need) => need.partId === partId);
  }

  /** How many of each part: a plate with others makes them along, as many as its prints give. */
  #targets(
    partId: string,
    variants: { yields: Record<string, number> }[],
    order: BookOrder | null,
  ): Record<string, number | null> {
    const { count } = this.#input;
    const [plate] = variants;
    if (plate === undefined || partsOf(plate).length === 1) return { [partId]: count };
    const prints = Math.ceil((count ?? 0) / (plate.yields[partId] ?? 1));
    return Object.fromEntries(
      partsOf(plate).map((id) => {
        if (id === partId) return [id, count];
        return [id, order === null ? prints * (plate.yields[id] ?? 0) : null];
      }),
    );
  }

  /** The queue the row goes to: a printer's own when it is named, else a location's. */
  async #queue(): Promise<
    | { queue: BookQueue }
    | { key: Question; ask: Resolution }
    | { refused: Extract<Resolution, { kind: 'refuse' }> }
  > {
    const { book, person, now } = this.#ctx;
    const input = this.#input;
    if (input.printer !== null) {
      const printers = await book.printers();
      if (isUnclear(input.printer)) return this.#which('printer', input.printer, printers);
      const own = await book.queuesOn(idOf(input.printer) ?? '');
      return this.#among(own);
    }
    const locations = await book.locations();
    if (isUnclear(input.location)) return this.#which('location', input.location, locations);
    const chosen = locations.filter(({ id }) => id === (idOf(input.location) ?? id));
    const queues = await Promise.all(chosen.map(({ id }) => book.queuesAt(id)));
    const picked = queues.flat().find(({ id }) => id === idOf(input.queue));
    if (picked !== undefined && input.asking !== 'queue') return { queue: picked };
    // A name one location has decides the location too.
    const having = queues.filter((list) => this.#fits(list));
    const at = having.length > 0 ? having : queues;
    if (at.length > 1 && input.asking !== 'queue') {
      const here = await book.whereIs(person.userId, now);
      const ids = new Set(at.map((list) => list[0]?.owner.id));
      const choices = chosen
        .filter(({ id }) => ids.has(id))
        .toSorted((a, b) => Number(here.has(b.id)) - Number(here.has(a.id)))
        .map(({ id, name }) => this.#set(name, { location: { id } }, here.has(id)));
      return this.#ask('location', this.#texts.whichLocation, choices);
    }
    return this.#among(at.flat());
  }

  #fits(queues: BookQueue[]): boolean {
    const { queue } = this.#input;
    return isUnclear(queue) && queues.some(({ id }) => queue.options.includes(id));
  }

  #among(queues: BookQueue[]): { queue: BookQueue } | { key: Question; ask: Resolution } {
    const { queue, asking } = this.#input;
    const texts = this.#ctx.texts;
    const offer = (list: BookQueue[]) =>
      list.map((one) => this.#set(queueName(one, texts), { queue: { id: one.id } }));
    if (asking === 'queue') return this.#ask('queue', this.#texts.whichQueue, offer(queues));
    if (isUnclear(queue)) {
      const fit = queues.filter(({ id }) => queue.options.includes(id));
      const [one] = fit;
      if (queue.known && fit.length === 1 && one !== undefined) return { queue: one };
      const say = queue.known ? texts.unclear : texts.unknown;
      const text = say(queue.words, this.#texts.whichQueue);
      return this.#ask('queue', text, offer(fit.length > 0 ? fit : queues));
    }
    const found =
      queues.find(({ id }) => id === idOf(queue)) ??
      queues.find(({ preset }) => preset === 'manual');
    return found === undefined
      ? this.#ask('queue', this.#texts.whichQueue, offer(queues))
      : { queue: found };
  }

  /** The colour rules of the row's parts: the order's, with a named colour over the first role. */
  async #colour(
    part: BookPart,
    order: BookOrder | null,
  ): Promise<
    { key: Question; ask: Resolution } | { rules: Record<string, ColourRule[]>; own: boolean }
  > {
    const { book } = this.#ctx;
    const { colour, material, asking } = this.#input;
    const colours = await book.colours();
    if (isUnclear(colour)) return this.#which('colour', colour, colours);
    if (isUnclear(material)) {
      return this.#which('material', material, materialItems(await book.materials()));
    }
    if (asking === 'colour') {
      const choices = [
        this.#set(this.#capital(this.#texts.anyColour), { colour: 'any', material: null }),
        ...colours.map(({ id, name }) => this.#set(name, { colour: { id } })),
      ];
      return this.#ask('colour', this.#texts.whichColour, choices);
    }
    const rules = Object.fromEntries(
      (order?.parts ?? [])
        .filter((one) => one.rules.length > 0)
        .map((one) => [one.partId, one.rules]),
    );
    if (colour === null && material === null) return { rules, own: false };
    const [role] = part.roles.toSorted((a, b) => a.position - b.position);
    if (role === undefined) return { rules, own: false };
    const before = rules[part.id] ?? [];
    const old = before.find(({ roleId }) => roleId === role.id);
    const value = idOf(colour);
    const kind = idOf(material);
    const rule: ColourRule = {
      roleId: role.id,
      materials: kind === null ? (colour === 'any' ? null : (old?.materials ?? null)) : [kind],
      mode: value !== null ? 'named' : colour === 'any' ? 'any' : (old?.mode ?? 'any'),
      values: value !== null ? [value] : colour === 'any' ? [] : (old?.values ?? []),
      effects: value === null && colour !== 'any' ? (old?.effects ?? null) : null,
    };
    const others = before.filter(({ roleId }) => roleId !== role.id);
    return { rules: { ...rules, [part.id]: [rule, ...others] }, own: true };
  }

  #capital(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  #set(label: string, patch: Partial<RowInput>, recommended = false): Button {
    return {
      label,
      ...(recommended ? { recommended } : {}),
      do: { do: 'set', patch: { asking: null, ...patch } },
    };
  }

  /** A question with its answers; more than fit are reached by typing the name. */
  #ask(key: Question, text: string, choices: Button[]): { key: Question; ask: Resolution } {
    const more = choices.length > CHOICES_MAX;
    const { somethingElse } = this.#ctx.texts;
    const typing = more ? ({ what: 'name', label: somethingElse, text } as const) : null;
    const rows = answers(this.#ctx, choices.slice(0, CHOICES_MAX), typing);
    return { key, ask: { kind: 'ask', text, rows } };
  }

  /** Asks what a name means that fits several things or none. */
  #which(
    key: 'part' | 'plate' | 'printer' | 'location' | 'order' | 'colour' | 'material',
    unclear: Exclude<Picked, { id: string }>,
    items: readonly { id: string; name: string }[],
  ): { key: Question; ask: Resolution } {
    const questions = {
      part: this.#texts.whichPart,
      plate: this.#texts.whichPlate,
      printer: this.#texts.whichPrinter,
      location: this.#texts.whichLocation,
      order: this.#texts.whichOrder,
      colour: this.#texts.whichColour,
      material: this.#texts.whichMaterial,
    };
    const { unclear: several, unknown, somethingElse } = this.#ctx.texts;
    const text = (unclear.known ? several : unknown)(unclear.words, questions[key]);
    const names = new Map(items.map(({ id, name }) => [id, name]));
    const choices = unclear.options.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [this.#set(name, { [key]: { id } })];
    });
    if (key === 'order') choices.push(this.#set(this.#texts.outside, { order: 'none' }));
    const rows = answers(this.#ctx, choices, { what: 'name', label: somethingElse, text });
    return { key, ask: { kind: 'ask', text, rows } };
  }

  #askPlate(
    part: BookPart,
    makers: { id: string; name: string }[],
    pure: { id: string; name: string }[],
  ): { key: Question; ask: Resolution } {
    const all = pure.length > 1 ? [this.#set(this.#texts.allPlates, { plate: null })] : [];
    const text = pure.length === 0 ? this.#texts.onlyMixed(part.name) : this.#texts.whichPlate;
    const choices = makers.map(({ id, name }) =>
      this.#set(name, { plate: { id }, part: { id: part.id } }),
    );
    return this.#ask('plate', text, [...all, ...choices]);
  }

  #askOrder(part: BookPart, needy: BookOrder[]): { key: Question; ask: Resolution } {
    const left = (order: BookOrder) => this.#need(order, part.id)?.left ?? 0;
    const outside = this.#set(this.#texts.outside, { order: 'none' });
    const [only] = needy;
    if (needy.length === 1 && only !== undefined) {
      const text = this.#texts.isForOrder(only.name, left(only), part.name);
      const yes = this.#set(this.#texts.forOrder, { order: { id: only.id } }, true);
      return this.#ask('order', text, [yes, outside]);
    }
    const choices = needy
      .slice(0, CHOICES_MAX - 1)
      .map((order, at) =>
        this.#set(
          this.#texts.orderNeeds(order.name, left(order)),
          { order: { id: order.id } },
          at === 0,
        ),
      );
    return this.#ask('order', this.#texts.whichOrder, [...choices, outside]);
  }

  /** The number on a row of an order is a limit, so it is asked what the person meant by it. */
  #askMeaning(
    part: BookPart,
    order: BookOrder,
    queue: BookQueue,
    rows: BookOrder['needs'][number]['queues'],
    existing: { cap: number | null } | null,
  ):
    | { key: Question; ask: Resolution }
    | { refused: Extract<Resolution, { kind: 'refuse' }> }
    | null {
    const { count } = this.#input;
    const texts = this.#ctx.texts;
    const here = queueName(queue, texts);
    const already = this.#texts.alreadyIn(here, part.name, order.name);
    const outside =
      count === null ? [] : [this.#set(this.#texts.moreOutside(count), { order: 'none' })];
    if (existing !== null) {
      if (existing.cap === count) return { refused: { kind: 'refuse', text: already } };
      const change = this.#set(this.#texts.changeLimit(count), { limit: true });
      return this.#ask('meaning', already, [change, ...outside]);
    }
    const [other] = rows;
    if (other === undefined || count === null) return null;
    const text = this.#texts.sharesCount(queueName(other, texts), part.name, order.name);
    const limit = this.#set(this.#texts.mayMake(here, count), { limit: true });
    return this.#ask('meaning', text, [limit, ...outside]);
  }

  #askCount(
    part: BookPart,
    variants: { yields: Record<string, number> }[],
    order: BookOrder | null,
  ): Resolution {
    const { anotherNumber, cancel } = this.#ctx.texts;
    const text = this.#texts.howMany(part.name);
    const most = Math.max(1, ...variants.map((plate) => plate.yields[part.id] ?? 0));
    const usual = [1, 2, 5, 10].map((prints) => prints * most);
    const rows = [
      usual.map((count) => this.#set(String(count), { count, fromWords: false, limit: false })),
      ...(order === null
        ? []
        : [[this.#set(this.#texts.changeLimit(null), { count: null, fromWords: false })]]),
      [
        { label: anotherNumber, do: { do: 'type', what: 'number', text } } as const,
        { label: cancel, do: { do: 'stop' } } as const,
      ],
    ];
    return { kind: 'ask', text, rows };
  }

  #askChange(): Resolution {
    const { number, queue, order, colourButton, platesButton, whatToChange } = this.#texts;
    const open = (label: string, asking: Question) => this.#set(label, { asking });
    return {
      kind: 'ask',
      text: whatToChange,
      rows: [
        [open(number, 'count'), open(queue, 'queue'), open(order, 'order')],
        [open(colourButton, 'colour'), open(platesButton, 'plate')],
        [this.#set(this.#ctx.texts.back, {})],
      ],
    };
  }
}

/** The colour of a row in words, by role when the part has several. */
async function colourText(row: Row, ctx: CommandContext): Promise<string> {
  const texts = ctx.texts.rows;
  const names = new Map((await ctx.book.colours()).map(({ id, name }) => [id, name]));
  const rules = row.rules[row.part.id] ?? [];
  const said = rules.map((rule) => {
    const colours =
      rule.mode === 'filament'
        ? texts.chosenFilaments
        : rule.values.map((value) => names.get(value) ?? value).join(texts.or);
    const materials = (rule.materials ?? []).join(texts.or);
    const what = [rule.mode === 'any' ? '' : colours, materials].filter((one) => one !== '');
    const role = row.part.roles.find(({ id }) => id === rule.roleId);
    const text = what.length === 0 ? texts.anyColour : what.join(' ');
    return row.part.roles.length > 1 && role !== undefined ? `${role.name}: ${text}` : text;
  });
  const asOrder = row.order !== null && !row.ownColour && said.length > 0;
  return texts.colour(said.length === 0 ? texts.anyColour : said.join(', '), asOrder);
}

/** The queue's name, with its location or printer when there are several. */
async function placeOf(queue: BookQueue, ctx: CommandContext): Promise<string> {
  const name = queueName(queue, ctx.texts);
  if (queue.owner.kind === 'printer') {
    const printer = (await ctx.book.printers()).find(({ id }) => id === queue.owner.id);
    return printer === undefined ? name : `${name}, ${printer.name}`;
  }
  const locations = await ctx.book.locations();
  const location = locations.find(({ id }) => id === queue.owner.id);
  return locations.length < 2 || location === undefined ? name : `${name}, ${location.name}`;
}

async function cardText(row: Row, input: RowInput, ctx: CommandContext): Promise<string[]> {
  const { rows, fromForwarded, fromWords } = ctx.texts;
  const place = await placeOf(row.queue, ctx);
  const count = row.targets[row.part.id] ?? null;
  const parts = new Map((await ctx.book.parts()).map(({ id, name }) => [id, name]));
  const all = Object.entries(row.targets)
    .toSorted(([a], [b]) => Number(b === row.part.id) - Number(a === row.part.id))
    .map(([id, target]) => rows.pieces(parts.get(id) ?? '', target ?? 0));
  const what =
    row.order === null
      ? rows.outsideOrders(all.join(', '))
      : rows.ofOrder(row.part.name, row.order.name, count, row.left);
  const lines =
    row.existing !== null
      ? [rows.limitCard(place, row.existing.cap, count), what]
      : [
          rows.addTo(place),
          what,
          rows.plates(row.plates.map(({ name }) => name).join(', ')),
          await colourText(row, ctx),
        ];
  const forwarded = input.forwarded.map((one) =>
    one === 'count'
      ? String(count)
      : one === 'part'
        ? row.part.name
        : row.plates.map(({ name }) => name).join(', '),
  );
  if (forwarded.length > 0) lines.push(fromForwarded(forwarded.join(', ')));
  if (input.fromWords && count !== null) lines.push(fromWords(count));
  return lines;
}

/** The queue a done command changed, as it is now. */
async function queueNow(outcome: RowOutcome, ctx: CommandContext): Promise<BookQueue | undefined> {
  const { owner, queueId } = outcome;
  const queues = await (owner.kind === 'printer'
    ? ctx.book.queuesOn(owner.id)
    : ctx.book.queuesAt(owner.id));
  return queues.find(({ id }) => id === queueId);
}

export const addToQueue: ActionHandler<RowDraft, RowInput> = {
  async start(draft, ctx) {
    const { book } = ctx;
    const one = async <T extends { id: string }>(
      named: Named | null,
      items: () => Promise<readonly T[]>,
      namesOf: (item: T) => string | string[],
    ): Promise<Picked | null> => (named === null ? null : pick(named, await items(), namesOf));
    const name = (item: { name: string }) => item.name;
    const printer = await one(draft.printer, () => book.printers(), name);
    const queues = async () => {
      if (printer !== null) return 'id' in printer ? book.queuesOn(printer.id) : [];
      const lists = (await book.locations()).map(({ id }) => book.queuesAt(id));
      return (await Promise.all(lists)).flat();
    };
    const plate = await one(draft.plate, () => book.plates(), name);
    const sources = (['part', 'plate', 'count'] as const).flatMap((key) => {
      const said = draft[key];
      return said === null ? [] : [{ key, from: saidIn(ctx, said) }];
    });
    return {
      part: await one(draft.part, () => book.parts(), name),
      plate,
      count: draft.count,
      printer,
      location: await one(draft.location, () => book.locations(), name),
      queue: await one(draft.queue, queues, queueNames),
      order: await one(draft.order, () => book.orders('active'), name),
      limit: false,
      colour: await one(
        draft.colour,
        () => book.colours(),
        (colour) => [colour.name, ...colour.otherNames],
      ),
      material: await one(draft.material, async () => materialItems(await book.materials()), name),
      asking: null,
      forwarded: sources.flatMap(({ key, from }) => (from === 'forwarded' ? [key] : [])),
      fromWords:
        ctx.own !== '' && sources.some(({ key, from }) => key === 'count' && from === 'guessed'),
    };
  },

  async resolve(input, ctx) {
    const found = await new Rows(input, ctx).look();
    if ('refused' in found) return found.refused;
    if ('ask' in found) return found.ask;
    const { row } = found;
    const { rows, change, no } = ctx.texts;
    return {
      kind: 'card',
      text: (await cardText(row, input, ctx)).join('\n'),
      same: JSON.stringify([
        row.queue.id,
        row.order?.id ?? null,
        row.plates.map(({ id }) => id),
        row.targets,
        row.rules,
        row.existing,
      ]),
      rows: [
        [
          {
            label: row.existing === null ? rows.add : rows.save,
            recommended: true,
            do: { do: 'run', how: 'run' },
          },
          { label: change, do: { do: 'set', patch: { asking: 'change' } } },
          { label: no, do: { do: 'stop' } },
        ],
      ],
    };
  },

  async typed(input, answer, ctx) {
    const found = await new Rows(input, ctx).look();
    if (!('key' in found)) return null;
    const { key } = found;
    const next = { ...input, asking: null };
    if (typeof answer === 'number') {
      return key === 'count' && answer > 0 ? { ...next, count: answer, fromWords: false } : null;
    }
    if (key === 'count' || key === 'meaning' || key === 'change') return null;
    const said = await addToQueue.start({ ...NOTHING, printer: null, [key]: answer } as RowDraft, {
      ...ctx,
      own: '',
      forwarded: null,
    });
    return { ...next, [key]: said[key] };
  },

  async run(input, _how, ctx): Promise<RunResult> {
    const { movedOn, rows } = ctx.texts;
    const found = await new Rows(input, ctx).look();
    if (!('row' in found)) return { state: 'failed', text: movedOn, outcome: null };
    const { queue, plates, targets, order, rules, existing, part } = found.row;
    const label = await placeOf(queue, ctx);
    const at = { queueId: queue.id, owner: queue.owner, label };
    if (existing !== null) {
      const after = targets[part.id] ?? null;
      const { status } = await ctx.act({
        method: 'PATCH',
        url: `/api/queue-rows/${existing.id}`,
        body: { targets: { ...limitsOf(queue, existing.id), [part.id]: after } },
      });
      if (status !== 200) return { state: 'failed', text: movedOn, outcome: null };
      const before = existing.cap;
      const outcome: RowOutcome = {
        kind: 'limited',
        rowId: existing.id,
        ...at,
        partId: part.id,
        before,
        after,
      };
      return {
        state: 'done',
        text: rows.limited(label, after),
        outcome,
        undo: rows.putBack(before),
      };
    }
    const { status, body } = await ctx.act({
      method: 'POST',
      url: `/api/queues/${queue.id}/rows`,
      body: {
        orderId: order?.id ?? null,
        plateIds: plates.map(({ id }) => id),
        targets,
        rules: Object.fromEntries(Object.entries(rules).filter(([id]) => id in targets)),
        group: { newAt: Math.max(0, ...queue.rows.map(({ group }) => group)) + 1 },
      },
    });
    if (status !== 201) return { state: 'failed', text: movedOn, outcome: null };
    const outcome: RowOutcome = { kind: 'added', rowId: (body as { id: string }).id, ...at };
    return { state: 'done', text: rows.added(label), outcome, undo: rows.remove };
  },

  async undo(stored, ctx) {
    const { movedOn, rows } = ctx.texts;
    const outcome = stored as RowOutcome;
    const queue = await queueNow(outcome, ctx);
    const row = queue?.rows.find(({ id }) => id === outcome.rowId);
    const failed = (text: string): RunResult => ({ state: 'failed', text, outcome });
    if (queue === undefined || row === undefined) return failed(movedOn);
    const url = `/api/queue-rows/${outcome.rowId}`;
    if (outcome.kind === 'added') {
      const printed = Object.values(row.progress).some(({ made, printing }) => made + printing > 0);
      if (printed) return failed(rows.tooLate(outcome.label));
      const { status } = await ctx.act({ method: 'DELETE', url });
      if (status !== 204) return failed(movedOn);
      return { state: 'done', text: rows.removed(outcome.label), outcome };
    }
    if ((row.targets[outcome.partId] ?? null) !== outcome.after) return failed(movedOn);
    const targets = { ...row.targets, [outcome.partId]: outcome.before };
    const { status } = await ctx.act({ method: 'PATCH', url, body: { targets } });
    if (status !== 200) return failed(movedOn);
    return { state: 'done', text: rows.limited(outcome.label, outcome.before), outcome };
  },
};

const NOTHING: RowDraft = {
  action: 'add_to_queue',
  part: null,
  plate: null,
  count: null,
  queue: null,
  printer: null,
  location: null,
  order: null,
  colour: null,
  material: null,
};

const limitsOf = (queue: BookQueue, rowId: string) =>
  queue.rows.find(({ id }) => id === rowId)?.targets ?? {};
