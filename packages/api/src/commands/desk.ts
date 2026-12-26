import {
  type ActionName,
  type Clock,
  commandTexts,
  type Draft,
  LANGUAGES,
  type Language,
} from '@plastic-barrel/core';
import type {
  AccountRepository,
  Proposal,
  ProposalChange,
  ProposalMode,
  ProposalRepository,
  ProposalState,
} from '@plastic-barrel/db';
import { holdsToken } from '../auth/tokens.ts';
import type { ActAs, ReadAs } from '../read-as.ts';
import type { SettingsService } from '../settings.ts';
import { BookUnread, FarmBook } from './book.ts';
import { type Mark, marksLeft, marksOf, missed } from './choose.ts';
import { loadFilament, unloadFilament } from './filament.ts';
import { setPartsMade } from './made.ts';
import type {
  ActionHandler,
  Button,
  CommandContext,
  Resolution,
  RunResult,
  Step,
} from './model.ts';
import { botPerson } from './person.ts';
import { cancelPrint, pausePrint, resumePrint } from './prints.ts';
import { addToQueue } from './rows.ts';
import { setSpool } from './spools.ts';
import { pauseWork, resumeWork } from './work.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long a question or a card waits for its answer. */
const WAIT_MS = 10 * MINUTE_MS;
/** How long what was done can be taken back, and a paused print cancelled. */
const KEEP_MS = DAY_MS;
/** After how long without word of a command the person is told to look at the printer. */
const LATE_MS = 10 * MINUTE_MS;
/** How long a proposal that never ran is kept. */
const UNUSED_MS = 7 * DAY_MS;
const DEFAULT_CHECK_MS = 5_000;
const WORDS_MAX = 200;

/** The choice of the button that takes back what was done. */
const UNDO = 'undo';

/** The chat a person writes from. */
export interface Asker {
  userId: string;
  channel: string;
  address: string;
}

export interface ProposalButton {
  /** What an answer names; it holds for this revision only. */
  choice: string;
  label: string;
  recommended: boolean;
  tone: 'danger' | null;
}

/** A question, a card or a result, as a chat shows it. */
export interface ProposalView {
  id: string;
  revision: number;
  state: ProposalState;
  text: string;
  rows: ProposalButton[][];
  /** What the person's next message is taken for. */
  awaits: 'number' | 'name' | null;
}

/** How a proposal stands after an answer to it. */
export interface AnsweredView extends ProposalView {
  /** Whether the answer was one to it; a typed text that was not is a message of its own. */
  taken: boolean;
}

/** One that changed by itself, for the chat at `address`. */
export interface ProposalNews extends ProposalView {
  address: string;
  at: Date;
}

/** The view as it is stored, with what each button does. */
interface StoredView {
  text: string;
  rows: Button[][];
  awaits: 'number' | 'name' | null;
  /** What must still hold at the press of a card. */
  same: string | null;
  /** The button that takes back what was done. */
  undo: string | null;
  /** A line under the text that the next change drops. */
  note: string | null;
}

export interface CommandDeskDeps {
  proposals: ProposalRepository;
  accounts: Pick<AccountRepository, 'getUser' | 'listUsers'>;
  settings: Pick<SettingsService, 'effective'>;
  readAs: ReadAs;
  actAs: ActAs;
  clock: Clock;
  onError: (error: unknown) => void;
  /** Reads a typed answer that is neither a number nor a name the farm has; null for no answer. */
  readAnswer(
    text: string,
    question: string,
    ctx: CommandContext,
  ): Promise<{ count: number | null; names: string[] } | null>;
  /** How often it looks at what waits; 5 seconds by default. */
  checkMs?: number;
}

type AnyHandler = ActionHandler<Draft, object>;

/** What an action works with, and what of it came from a forwarded text. */
type Input = object & { marks?: Mark[] };

const HANDLERS = {
  add_to_queue: addToQueue,
  pause_print: pausePrint,
  resume_print: resumePrint,
  cancel_print: cancelPrint,
  pause_work: pauseWork,
  resume_work: resumeWork,
  set_parts_made: setPartsMade,
  set_spool: setSpool,
  load_filament: loadFilament,
  unload_filament: unloadFilament,
} as unknown as Record<ActionName, AnyHandler>;

const OPEN: ReadonlySet<ProposalState> = new Set(['asking', 'ready']);

const plain = (text: string): StoredView => ({
  text,
  rows: [],
  awaits: null,
  same: null,
  undo: null,
  note: null,
});

const viewOf = (proposal: Proposal) => proposal.view as StoredView;
/** The input after an answer; what the person changed themself is not marked any more. */
const changed = (proposal: Proposal, after: Input): Input => {
  const before = proposal.input as Input;
  return { ...after, marks: marksLeft(before.marks ?? [], before, after) };
};
const handlerOf = (proposal: Pick<Proposal, 'action'>) => HANDLERS[proposal.action as ActionName];
const textsOf = (proposal: Proposal) => commandTexts(languageOf(proposal));

function languageOf({ language }: Proposal): Language {
  return LANGUAGES.find((one) => one === language) ?? 'en';
}

/**
 * Takes what people ask for from their words to the act: a question while something is open, then a
 * card, and the action at its button only (bot commands spec). Each step reads the farm anew, with
 * the person's permissions as they are then.
 */
export class CommandDesk {
  readonly #deps: CommandDeskDeps;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #prunedAt: Date | null = null;

  constructor(deps: CommandDeskDeps) {
    this.#deps = deps;
  }

  /** Makes a question, a card or a refusal of each action. */
  async propose(
    drafts: readonly Draft[],
    who: Asker,
    from: { mode: ProposalMode; own: string; forwarded: string | null },
  ): Promise<ProposalView[]> {
    const { language } = await this.#deps.settings.effective(who.userId);
    const views: ProposalView[] = [];
    for (const draft of drafts) {
      const ctx = await this.#context(who.userId, language, from);
      if (ctx === null) return views;
      const { input, change } = await this.#begin(draft, {}, ctx);
      const proposal = await this.#deps.proposals.create(
        {
          ...who,
          action: draft.action,
          mode: from.mode,
          language,
          input,
          view: change.view,
          state: change.state,
          expiresAt: change.expiresAt,
        },
        ctx.now,
      );
      views.push(this.#view(proposal));
    }
    return views;
  }

  /**
   * Takes a pressed button or a typed answer; null when this chat has no such proposal. An answer to
   * something that moved on changes nothing and gets what is current.
   */
  async answer(
    id: string,
    who: Asker,
    answer: { revision: number; choice: string } | { text: string },
  ): Promise<AnsweredView | null> {
    const proposal = await this.#deps.proposals.get(id);
    if (
      proposal === null ||
      proposal.userId !== who.userId ||
      proposal.channel !== who.channel ||
      proposal.address !== who.address
    ) {
      return null;
    }
    const untaken = { ...this.#view(proposal), taken: false };
    if (this.#isOver(proposal)) return untaken;
    const own = 'text' in answer ? answer.text : '';
    const ctx = await this.#context(proposal.userId, languageOf(proposal), { own });
    if (ctx === null) return null;
    if ('text' in answer) {
      // A password link pasted here goes to no model and is kept nowhere.
      if (proposal.state !== 'asking' || holdsToken(answer.text)) return untaken;
      const said = answer.text.trim().slice(0, WORDS_MAX);
      return { ...(await this.#typed(proposal, said, ctx)), taken: true };
    }
    if (answer.revision !== proposal.revision) return untaken;
    if (answer.choice === UNDO) {
      return { ...(await this.#undo(proposal, ctx)), taken: this.#canUndo(proposal) };
    }
    const step = OPEN.has(proposal.state)
      ? viewOf(proposal).rows.flat()[Number(answer.choice)]?.do
      : undefined;
    if (step === undefined) return untaken;
    return { ...(await this.#step(proposal, step, ctx)), taken: true };
  }

  /** What changed by itself in a channel after `since`, for its chats. */
  async news(channel: string, since: Date): Promise<ProposalNews[]> {
    return (await this.#deps.proposals.news(channel, since)).map((proposal) => ({
      ...this.#view(proposal),
      address: proposal.address,
      at: proposal.newsAt ?? proposal.changedAt,
    }));
  }

  async start(): Promise<void> {
    await this.recover().catch(this.#deps.onError);
    this.#timer = setInterval(() => void this.tick(), this.#deps.checkMs ?? DEFAULT_CHECK_MS);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** Tells of the acts a stop of the server broke off: nobody saw how they ended. */
  async recover(): Promise<void> {
    for (const proposal of await this.#deps.proposals.inState('running')) {
      const view = plain(textsOf(proposal).brokeOff);
      await this.#advance(proposal, { state: 'failed', view }, true);
    }
  }

  /** Looks at what waits for a printer, reminds of paused prints and clears out old proposals. */
  async tick(): Promise<void> {
    if (this.#running !== null) return this.#running;
    this.#running = this.#pass().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #pass(): Promise<void> {
    const { proposals, clock, onError } = this.#deps;
    const each = async (list: Promise<Proposal[]>, work: (one: Proposal) => Promise<void>) => {
      for (const proposal of await list) await work(proposal).catch(onError);
    };
    try {
      await each(proposals.inState('waiting'), (one) => this.#settle(one));
      await each(proposals.toRemind(clock.now()), (one) => this.#remind(one));
      const now = clock.now();
      if (this.#prunedAt === null || now.getTime() - this.#prunedAt.getTime() >= DAY_MS) {
        await proposals.prune(new Date(now.getTime() - UNUSED_MS));
        this.#prunedAt = now;
      }
    } catch (error) {
      onError(error);
    }
  }

  async #context(
    userId: string,
    language: Language,
    said: { own?: string; forwarded?: string | null } = {},
  ): Promise<CommandContext | null> {
    const { accounts, settings, readAs, actAs, clock } = this.#deps;
    const person = await botPerson(accounts, userId);
    if (person === null) return null;
    return {
      person,
      book: new FarmBook((url) => readAs(person, url)),
      act: (request) => actAs(person, request),
      holders: async (permission) =>
        (await accounts.listUsers())
          .filter(({ permissions }) => permissions.includes(permission))
          .map(({ username }) => username),
      texts: commandTexts(language),
      now: clock.now(),
      timeZone: (await settings.effective(userId)).timeZone,
      language,
      own: said.own ?? '',
      forwarded: said.forwarded ?? null,
    };
  }

  /** The context of the next step: the farm read anew, after an act changed it. */
  #afresh(ctx: CommandContext): CommandContext {
    const { readAs, clock } = this.#deps;
    const book = new FarmBook((url) => readAs(ctx.person, url));
    return { ...ctx, book, now: clock.now() };
  }

  async #begin(draft: Draft, patch: object, ctx: CommandContext) {
    let input: Input = {};
    const found = await this.#readable(ctx, async () => {
      const handler = HANDLERS[draft.action];
      const started = await handler.start(draft, ctx);
      input = { ...started, marks: marksOf(draft, started, ctx), ...patch };
      return handler.resolve(input, ctx);
    });
    return { input, change: this.#shown(found, input, ctx) };
  }

  async #look(action: string, input: object, ctx: CommandContext): Promise<Resolution> {
    return this.#readable(ctx, () => handlerOf({ action }).resolve(input, ctx));
  }

  /** A refusal instead of a list the person may not read. */
  async #readable(ctx: CommandContext, look: () => Promise<Resolution>): Promise<Resolution> {
    try {
      return await look();
    } catch (error) {
      if (!(error instanceof BookUnread) || error.status !== 403) throw error;
      return { kind: 'refuse', text: ctx.texts.noAccess };
    }
  }

  /** The state and the view of what a step found. */
  #shown(found: Resolution, input: Input, ctx: CommandContext, above: string | null = null) {
    const names = found.kind === 'card' ? (input.marks ?? []).map(({ name }) => name) : [];
    const text = [
      ...(above === null ? [] : [above]),
      found.text,
      ...(names.length === 0 ? [] : [ctx.texts.fromForwarded([...new Set(names)].join(', '))]),
    ].join('\n');
    const after = (ms: number) => new Date(ctx.now.getTime() + ms);
    if (found.kind === 'refuse') {
      const state: ProposalState = 'failed';
      return { state, view: plain(found.text), expiresAt: after(WAIT_MS), remindAt: null };
    }
    const card = found.kind === 'card';
    const remindMs = card ? found.remindMs : undefined;
    const state: ProposalState = card ? 'ready' : 'asking';
    return {
      state,
      view: { ...plain(text), rows: found.rows, same: card ? found.same : null },
      expiresAt: after(remindMs === undefined ? WAIT_MS : KEEP_MS),
      remindAt: remindMs === undefined ? null : after(remindMs),
    };
  }

  /** Stores a change of a proposal that is still as it was read, and gives what is current. */
  async #advance(proposal: Proposal, change: ProposalChange, news = false): Promise<ProposalView> {
    const { proposals, clock } = this.#deps;
    const now = clock.now();
    const to = { remindAt: null, ...change, ...(news ? { newsAt: now } : {}) };
    const from = { revision: proposal.revision, states: [proposal.state] };
    const next = await proposals.advance(proposal.id, from, to, now);
    return this.#view(next ?? (await proposals.get(proposal.id)) ?? proposal);
  }

  async #step(proposal: Proposal, step: Step, ctx: CommandContext): Promise<ProposalView> {
    const { texts, now } = ctx;
    switch (step.do) {
      case 'set': {
        const input = changed(proposal, { ...(proposal.input as Input), ...step.patch });
        const found = await this.#look(proposal.action, input, ctx);
        return this.#advance(proposal, { input, ...this.#shown(found, input, ctx) });
      }
      case 'type': {
        const how = step.what === 'number' ? texts.writeNumber : texts.writeName;
        const view: StoredView = {
          ...plain(`${step.text}\n${how}`),
          rows: [[{ label: texts.cancel, do: { do: 'stop' } }]],
          awaits: step.what,
        };
        const expiresAt = new Date(now.getTime() + WAIT_MS);
        return this.#advance(proposal, { state: 'asking', view, expiresAt });
      }
      case 'become': {
        const { action } = step.draft;
        const { input, change } = await this.#begin(step.draft, step.patch, ctx);
        return this.#advance(proposal, { action, input, ...change });
      }
      case 'stop':
        return this.#advance(proposal, { state: 'cancelled', view: plain(texts.stopped) });
      case 'run':
        return this.#run(proposal, step.how, ctx);
    }
  }

  /** Does what the card says, if the farm is still as it says. */
  async #run(proposal: Proposal, how: string, ctx: CommandContext): Promise<ProposalView> {
    const found = await this.#look(proposal.action, proposal.input as object, ctx);
    if (found.kind === 'refuse' && found.passing === true) {
      return this.#advance(proposal, this.#kept(proposal, found.text));
    }
    if (!this.#stillHolds(proposal, found)) {
      const above = found.kind === 'refuse' ? null : ctx.texts.changed;
      return this.#advance(proposal, this.#shown(found, proposal.input as Input, ctx, above));
    }
    return this.#claimed(proposal, ctx, async (claimed) => {
      const result = await handlerOf(claimed).run(claimed.input as object, how, ctx);
      if (result.state === 'kept') return this.#kept(proposal, result.text);
      return this.#came(claimed, result, ctx);
    });
  }

  /** The card as it was, with its buttons and its reminder, and why nothing was done. */
  #kept({ state, view, remindAt }: Proposal, note: string): ProposalChange {
    return { state, view: { ...(view as StoredView), note }, remindAt };
  }

  /** Whether what would happen now is what the card says. */
  #stillHolds(proposal: Proposal, found: Resolution): boolean {
    const { same } = viewOf(proposal);
    if (found.kind !== 'card' || same === null) return false;
    return found.same === same || (handlerOf(proposal).holds?.(same, found.same) ?? false);
  }

  async #undo(proposal: Proposal, ctx: CommandContext): Promise<ProposalView> {
    const { undo } = handlerOf(proposal);
    if (undo === undefined || !this.#canUndo(proposal)) return this.#view(proposal);
    return this.#claimed(proposal, ctx, async (claimed) => {
      const { state, text } = await undo(claimed.outcome, ctx);
      return state === 'failed'
        ? { state: 'done', view: { ...viewOf(claimed), note: text } }
        : { state: 'done', view: plain(text), undoneAt: ctx.now };
    });
  }

  /** Of presses that come at once only one gets to act; what broke off is said to have. */
  async #claimed(
    proposal: Proposal,
    ctx: CommandContext,
    act: (claimed: Proposal) => Promise<ProposalChange>,
  ): Promise<ProposalView> {
    const { proposals, onError } = this.#deps;
    const claimed = await proposals.advance(
      proposal.id,
      { revision: proposal.revision, states: [proposal.state] },
      { state: 'running', ranAt: proposal.ranAt ?? ctx.now, remindAt: null },
      ctx.now,
    );
    if (claimed === null) return this.#view((await proposals.get(proposal.id)) ?? proposal);
    let change: ProposalChange;
    try {
      change = await act(claimed);
    } catch (error) {
      onError(error);
      change = { state: 'failed', view: plain(ctx.texts.brokeOff) };
    }
    return this.#advance(claimed, change);
  }

  /** What an act came to: its result, or the next card. */
  async #came(proposal: Proposal, result: RunResult, ctx: CommandContext): Promise<ProposalChange> {
    const { outcome, text, undo = null } = result;
    if (result.state !== 'again' && result.state !== 'kept') {
      return { state: result.state, outcome, view: { ...plain(text), undo } };
    }
    const input: Input = { ...(proposal.input as Input), ...result.patch };
    const next = this.#afresh(ctx);
    const found = await this.#look(proposal.action, input, next);
    return { input, outcome, ...this.#shown(found, input, next) };
  }

  /**
   * Reads a typed answer. A number and a name the farm has need no model; other words cost one
   * request, and what neither can read is asked again.
   */
  async #typed(proposal: Proposal, said: string, ctx: CommandContext): Promise<ProposalView> {
    const handler = handlerOf(proposal);
    const input = proposal.input as object;
    const view = viewOf(proposal);
    const digits = /^\d[\d\s]*$/.test(said) ? Number(said.replace(/\s/g, '')) : null;
    let read = digits === null ? null : await handler.typed(input, digits, ctx);
    read ??= await handler.typed(input, { words: said, names: [] }, ctx);
    if (digits === null && (read === null || missed(read, said))) {
      const answer = await this.#deps.readAnswer(said, view.text, ctx);
      const { count = null, names = [] } = answer ?? {};
      read =
        (count === null ? null : await handler.typed(input, count, ctx)) ??
        (names.length === 0 ? null : await handler.typed(input, { words: said, names }, ctx)) ??
        read;
    }
    if (read === null) {
      const note = ctx.texts.notUnderstood(said);
      const expiresAt = new Date(ctx.now.getTime() + WAIT_MS);
      return this.#advance(proposal, { view: { ...view, note }, expiresAt });
    }
    const next = changed(proposal, read);
    const found = await this.#look(proposal.action, next, ctx);
    return this.#advance(proposal, { input: next, ...this.#shown(found, next, ctx) });
  }

  /** Looks whether the printer took a command that waited in Klipper. */
  async #settle(proposal: Proposal): Promise<void> {
    const ctx = await this.#context(proposal.userId, languageOf(proposal));
    if (ctx === null) return;
    const result = (await handlerOf(proposal).settle?.(proposal.outcome, ctx)) ?? null;
    if (result !== null) {
      await this.#advance(proposal, await this.#came(proposal, result, ctx), true);
      return;
    }
    const view = viewOf(proposal);
    const waited = ctx.now.getTime() - (proposal.ranAt ?? proposal.changedAt).getTime();
    if (waited >= KEEP_MS) {
      await this.#advance(proposal, { state: 'failed', view: plain(ctx.texts.brokeOff) }, true);
    } else if (waited >= LATE_MS && view.note === null) {
      await this.#advance(proposal, { view: { ...view, note: ctx.texts.lookAtPrinter } }, true);
    }
  }

  /**
   * Asks once more about a print that a started cancel left paused. The question is a proposal of its
   * own, so the chat gets a new message, and the old one loses its buttons.
   */
  async #remind(proposal: Proposal): Promise<void> {
    const { proposals } = this.#deps;
    const ctx = await this.#context(proposal.userId, languageOf(proposal));
    if (ctx === null || proposal.state !== 'ready') return;
    const found = await this.#look(proposal.action, proposal.input as object, ctx);
    const over = this.#isOver(proposal);
    // The next look may tell: the printer is away or busy now.
    if (!over && found.kind === 'refuse' && found.passing === true) return;
    const still = !over && this.#stillHolds(proposal, found);
    const { state } = await this.#advance(
      proposal,
      { state: 'expired', view: plain(still ? ctx.texts.askedAgain : ctx.texts.outOfDate) },
      true,
    );
    if (!still || state !== 'expired') return;
    const { action, mode, input, userId, channel, address, language, expiresAt } = proposal;
    const view = { ...viewOf(proposal), note: null };
    const again = await proposals.create(
      { action, mode, input, view, state: 'ready', userId, channel, address, language, expiresAt },
      ctx.now,
    );
    await this.#advance(again, {}, true);
  }

  #isOver({ state, expiresAt }: Proposal): boolean {
    return OPEN.has(state) && expiresAt <= this.#deps.clock.now();
  }

  #canUndo({ state, ranAt, undoneAt, view }: Proposal): boolean {
    if (state !== 'done' || ranAt === null || undoneAt !== null) return false;
    if ((view as StoredView).undo === null) return false;
    return this.#deps.clock.now().getTime() - ranAt.getTime() < KEEP_MS;
  }

  #view(proposal: Proposal): ProposalView {
    const { id, revision, state } = proposal;
    if (this.#isOver(proposal)) {
      const text = textsOf(proposal).outOfDate;
      return { id, revision, state: 'expired', text, rows: [], awaits: null };
    }
    const view = viewOf(proposal);
    let at = 0;
    const rows = OPEN.has(state)
      ? view.rows.map((row) =>
          row.map(({ label, recommended = false, danger = false }): ProposalButton => {
            const choice = String(at);
            at += 1;
            return { choice, label, recommended, tone: danger ? 'danger' : null };
          }),
        )
      : [];
    if (this.#canUndo(proposal) && view.undo !== null) {
      rows.push([{ choice: UNDO, label: view.undo, recommended: false, tone: null }]);
    }
    const text = view.note === null ? view.text : `${view.text}\n${view.note}`;
    return { id, revision, state, text, rows, awaits: view.awaits };
  }
}
