import {
  type AnswerPart,
  type AnswerPicture,
  APP_PAGES,
  answerPrompt,
  askerBlock,
  asksForPrinter,
  type Clock,
  Conversations,
  camerasAsked,
  camerasFor,
  checkedAdvice,
  checkedAnswer,
  clockAt,
  commandTexts,
  type DocSection,
  FACTS_MAX,
  type FactBlock,
  type FactContext,
  type FarmPicture,
  type FarmTopic,
  type Language,
  localDate,
  type Offered,
  type PromptImage,
  picturesFor,
  type QuestionLimitSettings,
  QuestionLimits,
  RUSSIAN_AGAIN,
  readAnswer,
  readSort,
  type Sorted,
  saysShow,
  sortPrompt,
  TextModelError,
  type TextModelFailure,
  type TextPrompt,
  TOPICS_PER_QUESTION,
  type TokenUse,
  withoutRussian,
} from '@plastic-barrel/core';
import type { AiConnectionRepository } from '@plastic-barrel/db';
import type { AiKeyWatch } from '../ai-key-watch.ts';
import type { Principal, RouteEntry } from '../auth/plugin.ts';
import { holdsToken } from '../auth/tokens.ts';
import type { ProposalView } from '../commands/desk.ts';
import type { CommandReader } from '../commands/reader.ts';
import { CameraUnreachable } from '../mjpeg.ts';
import { type ReadAs, readingOnce } from '../read-as.ts';
import { type CameraPrinter, cameraPrinters, type TakeShot } from './cameras.ts';
import {
  type CollectedText,
  collectFacts,
  type FactsDeps,
  type FactsFor,
  offeredTopics,
  type QuestionSubject,
  type SubjectFacts,
  UNREAD,
  within,
} from './facts.ts';
import { askModel, type AiConnectionInUse as Connection } from './model.ts';
import { sectionPath, sectionsFor } from './pages.ts';
import { farmPictures } from './pictures.ts';

/** How long the farm collects facts for one question, of the time the whole question has. */
const COLLECT_MS = 10_000;
/** Different pages of the documentation named under an answer. */
const PAGES_MAX = 2;
/** What it takes to look at a camera, as `GET /api/printers/{id}/cameras/{name}/snapshot` asks. */
const CAMERAS = 'printers.view';

export interface AnswerPage {
  /** The page's title. */
  title: string;
  /** The heading of the section the answer comes from. */
  heading: string;
  /** Its address on this server, under `/docs`. */
  path: string;
}

/** What the camera of one printer saw when the question was answered, or why it shows nothing. */
export interface AnswerCamera {
  /** The printer's name. */
  printer: string;
  /** The picture as a `data:` address, the way up the app shows it. */
  image: string | null;
  width: number | null;
  height: number | null;
  takenAt: Date | null;
  failure: 'no_camera' | 'no_answer' | null;
}

export type QuestionResult =
  | {
      outcome: 'answered';
      answer: string | null;
      /** The answer with its look: lines, bold words, links and pictures. */
      answerParts: AnswerPart[];
      advice: string | null;
      adviceParts: AnswerPart[];
      /** Shown to a person who asked to see a printer; their pictures go to no AI. */
      cameras: AnswerCamera[];
      pages: AnswerPage[];
    }
  | { outcome: 'docs_off'; pages: AnswerPage[] }
  | { outcome: 'unknown' | 'off_topic' | 'farm_off' | 'not_used' | 'secret' }
  /** A command: what the farm proposes to do, or in `text` why it proposes nothing. */
  | {
      outcome: 'proposed';
      text: string | null;
      proposals: ProposalView[];
      needsForwarded: boolean;
    }
  /** It is a question, and the person may only give commands. */
  | { outcome: 'may_not_ask' }
  | { outcome: 'limit'; retryAt: Date }
  | { outcome: 'failed'; reason: TextModelFailure };

/** The steps of an answer a person waits for: what the models and the farm take. */
type Step = 'subject' | 'sort' | 'command' | 'reads' | 'answer' | 'cameras';

/** How one question went and how long each step took; nothing the person or the model wrote. */
export interface QuestionLogEntry {
  /** What the question was sorted as; null when it was not. */
  kind: Sorted['kind'] | null;
  topics: FarmTopic[];
  outcome: QuestionResult['outcome'];
  /** Requests to the models and their tokens, without those of a command, which has its own entry. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** The part of the output that was thinking, from a provider that tells. */
  thinkingTokens: number;
  /** Milliseconds, only of the steps the question took. `reads` is the wait after the sorting. */
  steps: Partial<Record<Step, number>>;
  ms: number;
}

export interface AskedQuestion {
  /** Who asks, with the permissions the answer may use. */
  person: Principal;
  /** The one location the chat follows; null for the whole farm. */
  locationId: string | null;
  language: Language;
  timeZone: string;
  /** The place the person asks in, such as a chat: each has a conversation of its own. */
  place: string;
  question: string;
  subject: QuestionSubject | null;
  /** A photo the person attached, without its metadata; it is kept nowhere. */
  photo: PromptImage | null;
  /** The chat it was written in, where commands can be given; null in the app. */
  chat: AskedChat | null;
  /** A text of somebody else the person forwarded with it. */
  forwarded: string | null;
  signal: AbortSignal;
}

export interface AskedChat {
  channel: string;
  address: string;
  group: boolean;
  /** The person's own permissions, also those a group's answer may not use. */
  mayAsk: boolean;
  mayCommand: boolean;
  /** The chat shows proposals, and the message has words of the person's own. */
  takesCommands: boolean;
}

export interface QuestionDeskDeps {
  connections: Pick<AiConnectionRepository, 'connectionFor'>;
  keys: Pick<AiKeyWatch, 'recordCheck'>;
  fetchFn: typeof fetch;
  /** How long one question may take in all. */
  limitMs: number;
  /** How long its facts may take to collect; 10 seconds. */
  collectMs?: number;
  clock: Clock;
  pages: readonly DocSection[];
  /** Where the documentation's screenshots are served, by file; one that is not here is not shown. */
  screenshots: ReadonlyMap<string, Omit<AnswerPicture, 'alt'>>;
  routes: readonly RouteEntry[];
  facts: FactsDeps;
  subjectFacts: SubjectFacts;
  takeShot: TakeShot;
  commands: Pick<CommandReader, 'connection' | 'give'>;
  limits: () => Promise<QuestionLimitSettings>;
  /** Whether the farm agreed to photos in questions. */
  allowsPhotos: () => Promise<boolean>;
  log: (entry: QuestionLogEntry) => void;
  onError: (error: unknown, what: string) => void;
}

/** The texts that fit in `FACTS_MAX` characters together; the one that does not is cut. */
function fitting(texts: readonly CollectedText[]): CollectedText[] {
  let left = FACTS_MAX;
  return texts.flatMap(({ title, text }) => {
    const cut = text.slice(0, left);
    left -= cut.length;
    return cut === '' ? [] : [{ title, text: cut }];
  });
}

/**
 * Answers questions about the farm and its documentation (ask-the-farm spec): a first request sorts
 * the question, the farm collects what it needs as the person who asks, a second request words the
 * answer, and the farm shows it only when it checks out. It changes nothing at the farm, and neither
 * a question nor an answer is stored or logged; the log hears only what kind it was, how long each
 * step took and what it cost.
 */
export class QuestionDesk {
  readonly #deps: QuestionDeskDeps;
  readonly #limits: QuestionLimits;
  readonly #conversations: Conversations;

  constructor(deps: QuestionDeskDeps) {
    this.#deps = deps;
    this.#limits = new QuestionLimits(deps.clock);
    this.#conversations = new Conversations(deps.clock);
  }

  /** The connections that answer each kind of question; null while the kind is off. */
  async serving(): Promise<{ farm: Connection | null; docs: Connection | null }> {
    const [farm, docs] = await Promise.all([
      this.#deps.connections.connectionFor('farm_questions'),
      this.#deps.connections.connectionFor('docs_questions'),
    ]);
    return { farm, docs };
  }

  /**
   * Whether a question may carry a photo now: the farm agreed to it and the connection that would get
   * it accepts images. Only the connection for the farm's data ever gets one.
   */
  async photos(): Promise<'allowed' | 'not_allowed' | 'not_supported'> {
    if (!(await this.#deps.allowsPhotos())) return 'not_allowed';
    const { farm } = await this.serving();
    return farm?.acceptsImages === true ? 'allowed' : 'not_supported';
  }

  /** The answer, or null when the person may not see the subject or it does not exist. */
  async ask(asked: AskedQuestion): Promise<QuestionResult | null> {
    const { farm, docs } = await this.serving();
    const { chat } = asked;
    const commands = chat?.takesCommands === true ? await this.#deps.commands.connection() : null;
    if (chat !== null && !chat.mayAsk && (commands === null || !chat.mayCommand)) {
      return { outcome: 'may_not_ask' };
    }
    const sorter = farm ?? docs ?? commands;
    if (sorter === null) return { outcome: 'not_used' };
    // People paste the bot's own message with a password link in it; no provider may read that. A
    // photo's caption is the question; what is in the picture itself cannot be checked.
    if (holdsToken(asked.question) || holdsToken(asked.forwarded ?? ''))
      return { outcome: 'secret' };
    // What a subject brings, and a photo, may go to the connection for the farm's data only.
    if ((asked.subject !== null || asked.photo !== null) && farm === null)
      return { outcome: 'farm_off' };
    const { userId } = asked.person;
    const limits = await this.#deps.limits();
    // Nothing is read for a person at the limit; a subject that is not found does not count.
    const room = this.#limits.room(userId, limits);
    if (!room.ok) return { outcome: 'limit', retryAt: room.retryAt };
    const signal = AbortSignal.any([asked.signal, AbortSignal.timeout(this.#deps.limitMs)]);
    const ctx: FactContext = {
      now: this.#deps.clock.now(),
      timeZone: asked.timeZone,
      search: asked.question,
    };
    const entry: QuestionLogEntry = {
      kind: null,
      topics: [],
      outcome: 'failed',
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      steps: {},
      ms: 0,
    };
    const from = ctx.now.getTime();
    const subject =
      asked.subject === null
        ? undefined
        : await this.#timed(entry, 'subject', this.#subject(asked, ctx, signal));
    if (subject === null) return null;
    const limit = this.#limits.take(userId, limits);
    if (!limit.ok) return { outcome: 'limit', retryAt: limit.retryAt };
    const readAs = readingOnce(this.#deps.facts.readAs);
    const to = { asked, ctx, farm, docs, commands, sorter, subject, signal, readAs, entry };
    try {
      const result = await this.#answer(to);
      entry.outcome = result.outcome;
      return result;
    } catch (error) {
      if (error instanceof TextModelError) return { outcome: 'failed', reason: error.failure };
      throw error;
    } finally {
      this.#deps.log({ ...entry, ms: this.#deps.clock.now().getTime() - from });
    }
  }

  /** Adds how long `work` takes to its step. */
  async #timed<T>(entry: QuestionLogEntry, step: Step, work: Promise<T>): Promise<T> {
    const from = this.#deps.clock.now().getTime();
    try {
      return await work;
    } finally {
      const took = this.#deps.clock.now().getTime() - from;
      entry.steps[step] = (entry.steps[step] ?? 0) + took;
    }
  }

  /**
   * One request to a model, counted in the entry. A person waits and the farm checks what comes back,
   * so the model is to think little.
   */
  #model(
    { entry, signal }: { entry: QuestionLogEntry; signal: AbortSignal },
    step: 'sort' | 'answer',
    connection: Connection,
    prompt: TextPrompt,
  ): Promise<string> {
    entry.requests += 1;
    const onUsage = ({ input, output, thinking = 0 }: TokenUse) => {
      entry.inputTokens += input;
      entry.outputTokens += output;
      entry.thinkingTokens += thinking;
    };
    const answer = askModel(this.#deps, connection, prompt, signal, { effort: 'low', onUsage });
    return this.#timed(entry, step, answer);
  }

  async #answer(to: {
    asked: AskedQuestion;
    ctx: FactContext;
    farm: Connection | null;
    docs: Connection | null;
    commands: Connection | null;
    sorter: Connection;
    subject: { summary: string; blocks: CollectedText[] } | undefined;
    signal: AbortSignal;
    readAs: ReadAs;
    entry: QuestionLogEntry;
  }): Promise<QuestionResult> {
    const { asked, farm, docs, commands, sorter, subject, entry } = to;
    const { question, language, person, photo, chat, forwarded } = asked;
    const now = this.#nowInWords(to.ctx);
    // A conversation stays with the connection that heard it, so answers from the farm's data never
    // reach the documentation's connection when the farm's is switched off in the middle.
    const conversation = JSON.stringify([
      person.userId,
      asked.place,
      asked.subject,
      farm !== null ? farm.id : docs !== null ? 'docs' : sorter.id,
    ]);
    const earlier = this.#conversations.earlier(conversation);
    const topics = farm === null ? [] : offeredTopics(this.#deps.routes, person.permissions);
    const sortInput = {
      question,
      earlier,
      topics,
      subject: subject?.summary ?? null,
      asker: farm === null ? null : person.username,
      photo: asked.photo !== null,
      cameras: farm !== null && person.permissions.has(CAMERAS),
      commands: commands !== null,
      forwarded: commands !== null && forwarded !== null,
      language,
      now,
    };
    // Nearly every answer from the farm's data needs these, so they are read while the AI sorts.
    const pictures = farm === null ? [] : this.#kept(to);
    let sorted = readSort(await this.#model(to, 'sort', sorter, sortPrompt(sortInput)), sortInput);
    // Only the wish to see a printer offers its camera: people may be in the picture.
    const mayAsk = sortInput.cameras && (sorted.camera || saysShow(question));
    const printers = mayAsk ? await this.#cameraPrinters(to) : [];
    if (asksForPrinter(printers, question)) {
      // The words say it all, so what the model made of them does not count.
      sorted = { ...sorted, kind: 'farm', camera: true, question };
    }
    const { kind } = sorted;
    entry.kind = kind;
    entry.topics = sorted.topics;
    if (kind === 'action' && commands !== null && chat !== null) {
      const given = this.#deps.commands.give({
        userId: person.userId,
        chat,
        message: question,
        forwarded,
        // Another connection than the one that heard the conversation gets none of it.
        earlier: commands.id === sorter.id ? earlier : [],
        subject: subject?.summary ?? null,
        now,
        language,
        timeZone: to.ctx.timeZone,
        signal: asked.signal,
        elsewhere: docs !== null && chat.mayAsk,
      });
      const {
        text,
        proposals,
        question: isQuestion,
        needsForwarded,
      } = await this.#timed(entry, 'command', given);
      if (!isQuestion) {
        const shown = [text ?? [], proposals.map((one) => one.text)].flat().join('\n');
        // What was proposed is of the farm's data, so the documentation's connection never hears it.
        if (farm !== null || docs === null) {
          this.#conversations.add(conversation, { question, answer: shown });
        }
        return { outcome: 'proposed', text, proposals, needsForwarded };
      }
    }
    if (chat !== null && !chat.mayAsk) return { outcome: 'may_not_ask' };
    // The connection for commands sorts when it is the only one; it answers no question.
    if (farm === null && docs === null) {
      return { outcome: kind === 'off_topic' ? 'off_topic' : 'farm_off' };
    }
    if (kind === 'off_topic') return { outcome: 'off_topic' };
    // Answered from the documentation alone, without the farm's data.
    const manual = kind === 'how_to' || kind === 'at_printer' || kind === 'action';
    const ctx = { ...to.ctx, search: `${sorted.question} ${sorted.search}` };
    if (kind === 'farm' && farm === null) return { outcome: 'farm_off' };
    if (manual && docs === null) {
      return { outcome: 'docs_off', pages: this.#pages(this.#sections(sorted, language)) };
    }

    // The documentation's connection never gets facts of the farm.
    const withFacts = farm !== null && (!manual || subject !== undefined || photo !== null);
    // Also for a question about printing: a model may take work at a printer for one, and general
    // advice must not stand in for the buttons the manager has for it.
    const sections = docs !== null && kind !== 'farm' ? this.#sections(sorted, language) : [];
    const seesCamera = withFacts && !manual && sorted.camera;
    const [facts, kept] = withFacts
      ? await this.#timed(
          entry,
          'reads',
          Promise.all([this.#facts(to, sorted, ctx, manual), seesCamera ? [] : pictures]),
        )
      : [[], []];
    const looks = camerasFor(
      seesCamera ? printers : [],
      `${sorted.question} ${question}`,
      subject?.summary ?? null,
    );
    const ofFarm = picturesFor(
      kept,
      facts.map(({ text }) => text),
      ctx.search,
    );
    const about = facts.length === 0 ? [] : [...facts, askerBlock(person.username)];
    const blocks: FactBlock[] = [
      ...about.map((fact, i) => ({ id: `F${i + 1}`, ...fact })),
      ...sections.map((section, i) => ({
        id: `D${i + 1}`,
        title:
          section.heading === section.title
            ? section.title
            : `${section.title}: ${section.heading}`,
        text: section.text,
      })),
    ];
    const advice =
      kind === 'printing' || kind === 'at_printer' || subject !== undefined || photo !== null;
    // A person who told the bot to do something hears that it cannot, also when nothing says how.
    const nothing: QuestionResult =
      kind === 'action' && commands !== null
        ? {
            outcome: 'proposed',
            text: commandTexts(language).notOffered,
            proposals: [],
            needsForwarded: false,
          }
        : { outcome: 'unknown' };
    if (blocks.length === 0 && !advice) return nothing;
    const answerer = withFacts ? farm : (docs ?? sorter);
    // The sorted question may be completed from the conversation, so from the farm's data. Another
    // connection than the one that heard it gets the person's own words.
    const wording = answerer.id === sorter.id ? sorted.question : question;
    const { offered, pages, screenshots, ownPictures, cameras } = this.#offered(
      sections,
      ofFarm,
      looks.offered,
      asked,
      answerer.id === farm?.id,
    );
    const prompt = answerPrompt({
      question: wording,
      language,
      now,
      blocks,
      action: kind === 'action',
      commands: commands !== null,
      advice,
      photo,
      pages,
      pictures: screenshots,
      farmPictures: ownPictures,
      cameras: [...cameras].map(([id, { name }]) => ({ id, printer: name })),
    });
    const said = async (prompt: TextPrompt) =>
      withoutRussian(readAnswer(await this.#model(to, 'answer', answerer, prompt)), blocks);
    let { read, dropped } = await said(prompt);
    if (dropped) {
      ({ read } = await said({ ...prompt, user: `${prompt.user}\n\n${RUSSIAN_AGAIN}` }));
    }
    const checked = checkedAnswer(read, blocks, wording, offered);
    const general = checkedAdvice(read, advice);
    const looking = camerasAsked(read.answer, cameras, looks.named);
    const seen =
      looking.length === 0
        ? []
        : await this.#timed(
            entry,
            'cameras',
            Promise.all(looking.map((printer) => this.#look(printer))),
          );
    const shown = [
      checked?.text ?? general?.text ?? [],
      seen.map(
        ({ printer, image }) =>
          `(${image === null ? 'no picture' : 'the picture'} from the camera of ${printer})`,
      ),
    ].flat();
    if (shown.length === 0) return nothing;
    this.#conversations.add(conversation, { question, answer: shown.join('\n') });
    const used = sections.filter((_, i) => checked?.used.includes(`D${i + 1}`));
    return {
      outcome: 'answered',
      answer: checked?.text ?? null,
      answerParts: checked?.parts ?? [],
      advice: general?.text ?? null,
      adviceParts: general?.parts ?? [],
      cameras: seen,
      pages: this.#pages(used),
    };
  }

  #collecting(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, AbortSignal.timeout(this.#deps.collectMs ?? COLLECT_MS)]);
  }

  async #subject(asked: AskedQuestion, ctx: FactContext, signal: AbortSignal) {
    const { person, locationId, subject } = asked;
    if (subject === null) return null;
    const collecting = this.#collecting(signal);
    try {
      const facts = await within(
        collecting,
        this.#deps.subjectFacts({ person, ctx, locationId, signal: collecting, subject }),
      );
      return facts === null ? null : { ...facts, blocks: fitting(facts.blocks) };
    } catch (error) {
      this.#deps.onError(error, 'the subject');
      const what = subject.type === 'printer' ? 'printer' : 'print';
      return {
        summary: `a ${what} at the farm`,
        blocks: [{ title: `The ${what}`, text: UNREAD }],
      };
    }
  }

  async #facts(
    to: {
      asked: AskedQuestion;
      subject: { blocks: CollectedText[] } | undefined;
      signal: AbortSignal;
      readAs: ReadAs;
    },
    sorted: Sorted,
    ctx: FactContext,
    manual: boolean,
  ): Promise<CollectedText[]> {
    const { person, locationId } = to.asked;
    const facts: FactsFor = { person, ctx, locationId, signal: this.#collecting(to.signal) };
    const needed: FarmTopic[] = sorted.camera ? ['printers', ...sorted.topics] : sorted.topics;
    const topics = manual ? [] : [...new Set(needed)].slice(0, TOPICS_PER_QUESTION);
    return [
      ...(to.subject?.blocks ?? []),
      ...(await collectFacts(
        { ...this.#deps.facts, readAs: to.readAs },
        facts,
        topics,
        this.#deps.onError,
      )),
    ];
  }

  /** The pictures the farm keeps; an answer does without them when they cannot be read. */
  async #kept({
    asked,
    ctx,
    signal,
    readAs,
  }: {
    asked: AskedQuestion;
    ctx: FactContext;
    signal: AbortSignal;
    readAs: ReadAs;
  }): Promise<FarmPicture[]> {
    const { person, locationId, subject } = asked;
    const collecting = this.#collecting(signal);
    const read = farmPictures(readAs, { person, ctx, locationId, signal: collecting }, subject);
    return within(collecting, read).catch((error: unknown) => {
      this.#deps.onError(error, 'the pictures of the farm');
      return [];
    });
  }

  /** The printers whose cameras the person may look at; none when they cannot be read. */
  async #cameraPrinters({
    asked,
    ctx,
    signal,
    readAs,
  }: {
    asked: AskedQuestion;
    ctx: FactContext;
    signal: AbortSignal;
    readAs: ReadAs;
  }): Promise<CameraPrinter[]> {
    const { person, locationId } = asked;
    const to = { person, ctx, locationId, signal: this.#collecting(signal) };
    return cameraPrinters(readAs, to).catch((error: unknown) => {
      this.#deps.onError(error, 'the cameras of the farm');
      return [];
    });
  }

  /** What the printer's camera sees now. A camera without a picture leaves the answer as it is. */
  async #look({ id, name, camera }: CameraPrinter): Promise<AnswerCamera> {
    const none = { printer: name, image: null, width: null, height: null, takenAt: null };
    if (camera === null) return { ...none, failure: 'no_camera' };
    try {
      const shot = await this.#deps.takeShot(id, camera);
      return { ...none, ...shot, takenAt: this.#deps.clock.now(), failure: null };
    } catch (error) {
      if (!(error instanceof CameraUnreachable)) this.#deps.onError(error, 'a camera');
      return { ...none, failure: 'no_answer' };
    }
  }

  /** The sections that fit the question, in the person's language, as many as fit in the prompt. */
  #sections({ kind, question, search }: Sorted, language: Language): DocSection[] {
    let left = FACTS_MAX;
    const found = sectionsFor(this.#sectionsIn(language), `${question} ${search}`, kind);
    return found.filter((section) => {
      left -= section.text.length;
      return left >= 0;
    });
  }

  /** One array for each language, since the search keeps its index by the array. */
  readonly #byLanguage = new Map<Language, DocSection[]>();
  #sectionsIn(language: Language): DocSection[] {
    const kept = this.#byLanguage.get(language);
    if (kept !== undefined) return kept;
    const sections = this.#deps.pages.filter((section) => section.language === language);
    this.#byLanguage.set(language, sections);
    return sections;
  }

  /**
   * What the answer may link to and show: the sections it gets, their screenshots, pages of the app,
   * the farm's own pictures of what the facts tell of, and cameras for a person who asks to see one. The model reads ids and names. A page the person may not open is named too, since which ones
   * they may open is nobody's business outside; a link to it is dropped.
   */
  #offered(
    sections: readonly DocSection[],
    ofFarm: readonly FarmPicture[],
    printers: readonly CameraPrinter[],
    asked: AskedQuestion,
    toFarm: boolean,
  ) {
    const { person, subject, language } = asked;
    const links = new Map(sections.map((section, i) => [`D${i + 1}`, sectionPath(section)]));
    const pages: { id: string; name: string }[] = [];
    const page = (name: string, path: string | null) => {
      const id = `A${pages.length + 1}`;
      pages.push({ id, name });
      if (path !== null) links.set(id, path);
    };
    if (sections.length > 0) {
      for (const { name, path, permissions } of APP_PAGES) {
        const opens =
          permissions.length === 0 || permissions.some((p) => person.permissions.has(p));
        page(name[language], opens ? path : null);
      }
    }
    if (toFarm && subject?.type === 'printer') {
      page('the page of the printer the question is about', `/printers/${subject.id}`);
    }
    const shown = sections.flatMap((section, i) =>
      (section.pictures ?? []).flatMap(({ file, alt }) => {
        const at = this.#deps.screenshots.get(file);
        return at === undefined ? [] : [{ block: `D${i + 1}`, alt, ...at }];
      }),
    );
    const screenshots = shown.map(({ block, alt }, i) => ({ id: `P${i + 1}`, block, alt }));
    const ownPictures = ofFarm.map(({ about }, i) => ({ id: `P${shown.length + i + 1}`, about }));
    const all: AnswerPicture[] = [
      ...shown.map(({ block: _, ...picture }) => picture),
      ...ofFarm.map(({ path, alt }) => ({ path, alt, width: null, height: null })),
    ];
    const offered: Offered = {
      links,
      pictures: new Map(all.map((picture, i) => [`P${i + 1}`, picture])),
    };
    const cameras = new Map(printers.map((one, i) => [`P${all.length + i + 1}`, one]));
    return { offered, pages, screenshots, ownPictures, cameras };
  }

  #pages(sections: readonly DocSection[]): AnswerPage[] {
    const first = sections.filter(
      ({ page }, i) => sections.findIndex((other) => other.page === page) === i,
    );
    return first.slice(0, PAGES_MAX).map((section) => ({
      title: section.title,
      heading: section.heading,
      path: sectionPath(section),
    }));
  }

  #nowInWords({ now, timeZone }: FactContext): string {
    const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone }).format(now);
    return `${day} ${localDate(now, timeZone)}, ${clockAt(now, timeZone)}`;
  }
}
