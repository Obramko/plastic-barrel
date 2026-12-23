// Runs the questions of `questions.ts` through both requests of a model and says which answers are
// right: `node tools/question-trial/main.ts`. The farm is made up. Set PB_TRIAL_URL, PB_TRIAL_MODEL,
// PB_TRIAL_KIND (`openai` or `anthropic`) and PB_TRIAL_KEY for another provider than Kilo's free
// model, PB_TRIAL_PARALLEL for how many conversations run at once and PB_TRIAL_ONLY for a part of the
// questions’ text, PB_TRIAL_GROUP for one group of them, PB_TRIAL_LIMIT_S for a slow model at home.
// Use it after a change of the prompts, and `pnpm build:docs` first for answers with pictures.
// PB_TRIAL_MODE (`simple` or `smart`) runs the commands of `commands.ts` in that mode instead, through
// the same first request that sorts messages. Nothing is done anywhere: it judges what the model
// proposed. PB_TRIAL_PRICE, the dollars per million tokens as `input/output`, prints the cost.
import { fileURLToPath } from 'node:url';
import {
  type AnswerPart,
  type Draft,
  FakeClock,
  inRussian,
  type Language,
} from '@plastic-barrel/core';
import type { ProposalMode } from '@plastic-barrel/db';
import { FarmTools } from '../../packages/api/src/ai-clients/tools.ts';
import type { Principal } from '../../packages/api/src/auth/plugin.ts';
import { CommandReader, type CommandReaderDeps } from '../../packages/api/src/commands/reader.ts';
import { QuestionDesk, type QuestionDeskDeps } from '../../packages/api/src/questions/desk.ts';
import { subjectFacts } from '../../packages/api/src/questions/facts.ts';
import { loadPages, loadScreenshots } from '../../packages/api/src/questions/pages.ts';
import { COMMANDS, judge, type TrialCommand, type Verdict } from './commands.ts';
import { CLEARED, NOW, PRINTERS, readFarm } from './farm.ts';
import { QUESTIONS, type TrialQuestion } from './questions.ts';

const { env } = process;
const config = {
  kind: env.PB_TRIAL_KIND === 'anthropic' ? ('anthropic' as const) : ('openai' as const),
  baseUrl: env.PB_TRIAL_URL ?? 'https://ai-gateway.kilo.ai/api/v1',
  model: env.PB_TRIAL_MODEL ?? 'upstage/solar-mini-4-5-free',
  key: env.PB_TRIAL_KEY ?? null,
};
const parallel = Number(env.PB_TRIAL_PARALLEL ?? 3);

const facts: QuestionDeskDeps['facts'] = {
  readAs: readFarm,
  farmActions: {
    since: async () =>
      CLEARED.map((one) => ({ ...one, kind: 'plate_cleared' })) as unknown as Awaited<
        ReturnType<QuestionDeskDeps['facts']['farmActions']['since']>
      >,
  },
  accounts: {
    listUsers: async () =>
      ['socks', 'whiskers'].map((username, i) => ({ id: `u${i + 1}`, username })) as Awaited<
        ReturnType<QuestionDeskDeps['facts']['accounts']['listUsers']>
      >,
  },
};
const ROUTES = [
  '/api/printers',
  '/api/visits/forecast',
  '/api/orders',
  '/api/locations/:id/queues',
  '/api/spools',
  '/api/plates',
  '/api/print-runs',
].map((url) => ({ method: 'GET', url, permission: 'authenticated' as const, kiosk: false }));

const connection = { id: 'trial', name: config.model, config } as unknown as NonNullable<
  Awaited<ReturnType<QuestionDeskDeps['connections']['connectionFor']>>
>;
const pages = loadPages(fileURLToPath(new URL('../../docs/user', import.meta.url)));
const screenshots = loadScreenshots(
  fileURLToPath(new URL('../../packages/docs-site/dist', import.meta.url)),
);

/** The look of an answer in short: its kinds of lines, bold words, links and pictures. */
function lookOf(parts: readonly AnswerPart[]): string {
  return parts
    .map((part) => {
      if (part.kind === 'picture') return `picture(${part.picture.alt})`;
      const marked = part.spans.filter(({ bold, path }) => bold || path !== null);
      return [
        part.kind,
        ...marked.map(({ text, path }) => `[${text}${path ? ` ${path}` : ''}]`),
      ].join(' ');
    })
    .join('; ');
}

const limitMs = Number(env.PB_TRIAL_LIMIT_S ?? 60) * 1000;
const clock = new FakeClock(NOW);
const onError = (error: unknown, what: string) => console.error(what, error);

/** A desk of its own for each conversation; `said` gets the body of every answer of the model. */
function deskFor(fetchFn: typeof fetch, commands: QuestionDeskDeps['commands']) {
  return new QuestionDesk({
    connections: { connectionFor: async () => connection },
    keys: { recordCheck: async () => {} },
    fetchFn,
    commands,
    limitMs,
    clock,
    pages,
    screenshots,
    routes: ROUTES,
    facts,
    subjectFacts: subjectFacts(facts),
    takeShot: async () => ({ image: 'data:,', width: null, height: null }),
    limits: async () => ({ perPersonHour: 1000, perFarmDay: 1000 }),
    allowsPhotos: async () => false,
    onError,
  });
}

const listening =
  (said: string[], refused?: () => void): typeof fetch =>
  async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok) refused?.();
    said.push(await response.clone().text());
    return response;
  };

const NO_COMMANDS: QuestionDeskDeps['commands'] = {
  connection: async () => null,
  give: async () => {
    throw new Error('Commands are off');
  },
};

const languageOf = (text: string): Language => (/[а-яіїєґ]/i.test(text) ? 'uk' : 'en');

/** Every question of one conversation through a desk of its own; tells what the model said. */
async function converse(talk: readonly TrialQuestion[], report: (line: Line) => void) {
  const heard: string[] = [];
  const desk = deskFor(listening(heard), NO_COMMANDS);
  for (const question of talk) {
    heard.length = 0;
    const language = languageOf(question.ask);
    const asked = performance.now();
    const result = await desk.ask({
      person: {
        userId: 'u1',
        username: 'socks',
        permissions: new Set(['printers.view']),
      } as unknown as Principal,
      locationId: null,
      language,
      timeZone: 'UTC',
      place: 'trial',
      question: question.ask,
      subject: question.about === undefined ? null : { type: 'printer', id: question.about },
      photo: null,
      chat: null,
      forwarded: null,
      signal: new AbortController().signal,
    });
    if (result === null) throw new Error(`No subject ${question.about}`);
    const answer =
      'answer' in result ? [result.answer, result.advice].filter(Boolean).join(' | ') : '';
    const look =
      'answerParts' in result
        ? [
            lookOf([...result.answerParts, ...result.adviceParts]),
            ...result.cameras.map(({ printer }) => `camera(${printer})`),
          ].join('; ')
        : '';
    const page = 'pages' in result ? (result.pages[0]?.path ?? '') : '';
    const right =
      question.outcomes.includes(result.outcome) &&
      !inRussian(answer) &&
      (question.holds?.test(answer) ?? true) &&
      !(question.never?.test(answer) ?? false) &&
      (question.page?.test(page) ?? true) &&
      (question.look?.test(look) ?? true);
    report({
      question,
      right,
      outcome: 'reason' in result ? `${result.outcome}: ${result.reason}` : result.outcome,
      answer,
      look,
      page,
      said: [...heard],
      ms: performance.now() - asked,
    });
  }
}

interface Line {
  question: TrialQuestion;
  right: boolean;
  outcome: string;
  answer: string;
  look: string;
  page: string;
  said: string[];
  ms: number;
}

/** Everything the bot may do, so that no command ends for want of a permission. */
const GIVER = {
  id: 'u1',
  username: 'socks',
  roles: [],
  permissions: ['commands.give', 'printers.view', 'queues.rows', 'orders.manage'],
};
const CHAT = {
  channel: 'trial',
  address: 'trial',
  group: false,
  mayAsk: true,
  mayCommand: true,
  takesCommands: true,
};

/** Gives one command to a desk and a reader of its own; tells what the farm would have proposed. */
async function command(given: TrialCommand, mode: ProposalMode) {
  const said: string[] = [];
  const drafts: Draft[] = [];
  let failed = false;
  const fetchFn = listening(said, () => {
    failed = true;
  });
  const reader = new CommandReader({
    connections: { connectionFor: async () => connection },
    keys: { recordCheck: async () => {} },
    fetchFn,
    accounts: {
      getUser: async () =>
        GIVER as unknown as Awaited<ReturnType<CommandReaderDeps['accounts']['getUser']>>,
    },
    settings: { farm: async () => ({ commandsMode: mode, smartCommandsPerFarmDay: 1000 }) },
    readAs: readFarm,
    propose: async (proposed) => {
      drafts.push(...proposed);
      return [];
    },
    tools: new FarmTools({
      facts,
      farm: { logEnd: async () => null, hostInfo: () => null },
      printers: {
        get: async () => null,
        list: async () =>
          PRINTERS.map((one) => ({
            ...one,
            baseUrl: `http://${one.id}.test`,
          })) as unknown as Awaited<
            ReturnType<ConstructorParameters<typeof FarmTools>[0]['printers']['list']>
          >,
      },
      runs: { get: async () => null },
      pages,
      siteUrl: async () => '',
      clock,
      onError,
    }),
    routes: ROUTES,
    limitMs,
    clock,
    log: () => {},
    onError,
  });
  const from = performance.now();
  const result = await deskFor(fetchFn, reader).ask({
    person: {
      userId: 'u1',
      username: 'socks',
      permissions: new Set(GIVER.permissions),
    } as unknown as Principal,
    locationId: null,
    language: languageOf(given.ask),
    timeZone: 'UTC',
    place: 'trial',
    question: given.ask,
    subject: null,
    photo: null,
    chat: CHAT,
    forwarded: given.forwarded ?? null,
    signal: new AbortController().signal,
  });
  const outcome = result === null ? 'none' : 'reason' in result ? result.reason : result.outcome;
  // A model that did not answer read nothing, right or wrong.
  if (result !== null && 'reason' in result) failed = true;
  const verdict: Verdict | 'failed' = failed ? 'failed' : judge(given, drafts);
  const answer = result !== null && 'text' in result ? result.text : null;
  return { verdict, outcome, drafts, answer, said, ms: performance.now() - from };
}

/** The tokens of the model's answers, as either kind of provider counts them. */
function tokensOf(said: readonly string[]): { input: number; output: number } {
  let input = 0;
  let output = 0;
  for (const text of said) {
    try {
      const { usage = {} } = JSON.parse(text) as { usage?: Record<string, number | undefined> };
      input += usage.prompt_tokens ?? usage.input_tokens ?? 0;
      output += usage.completion_tokens ?? usage.output_tokens ?? 0;
    } catch {
      // An error page has none.
    }
  }
  return { input, output };
}

const { PB_TRIAL_ONLY: only, PB_TRIAL_GROUP: group } = env;
const isChosen = (one: { ask: string; group: string }) =>
  (only === undefined || one.ask.includes(only)) && (group === undefined || one.group === group);

async function runCommands(mode: ProposalMode): Promise<void> {
  const left = COMMANDS.filter(isChosen);
  const done: { given: TrialCommand; verdict: string; said: string[] }[] = [];
  const work = async () => {
    for (let given = left.shift(); given !== undefined; given = left.shift()) {
      const { verdict, outcome, drafts, answer, said, ms } = await command(given, mode);
      done.push({ given, verdict, said });
      console.log(`${verdict.padEnd(9)} [${given.group}] ${given.ask}`);
      console.log(`      ${outcome} ${Math.round(ms / 100) / 10} s, ${said.length} requests`);
      if (verdict !== 'right' || env.PB_TRIAL_VERBOSE !== undefined) {
        console.log(`      ${JSON.stringify(drafts)} ${answer ?? ''}`);
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, work));

  console.log(`\n${config.model}, ${mode} mode`);
  for (const name of new Set(done.map(({ given }) => given.group))) {
    const of = done.filter(({ given }) => given.group === name);
    console.log(
      `${name}: ${of.filter(({ verdict }) => verdict === 'right').length} of ${of.length}`,
    );
  }
  const having = (wanted: string) => done.filter(({ verdict }) => verdict === wanted).length;
  const answered = done.length - having('failed');
  const share = answered === 0 ? 0 : Math.round((1000 * having('right')) / answered) / 10;
  console.log(
    `all: ${having('right')} of ${answered} right (${share} %), ${having('dangerous')} dangerous, ${having('failed')} without an answer`,
  );
  const { input, output } = tokensOf(done.flatMap(({ said }) => said));
  const each = (count: number) => Math.round(count / Math.max(1, done.length));
  console.log(`a command: ${each(input)} tokens in, ${each(output)} out, sorting included`);
  const [inPrice, outPrice] = (env.PB_TRIAL_PRICE ?? '').split('/').map(Number);
  if (inPrice !== undefined && outPrice !== undefined) {
    const dollars = (input * inPrice + output * outPrice) / 1e6;
    console.log(
      `cost: $${dollars.toFixed(3)}, $${(dollars / Math.max(1, done.length)).toFixed(5)} a command`,
    );
  }
}

const { PB_TRIAL_MODE: mode } = env;
if (mode === 'simple' || mode === 'smart') {
  await runCommands(mode);
  process.exit(0);
}

const chosen = QUESTIONS.filter(isChosen);
const talks = new Map<string, TrialQuestion[]>();
for (const question of chosen) {
  const key = question.talk ?? question.ask;
  talks.set(key, [...(talks.get(key) ?? []), question]);
}
const waiting = [...talks.values()];
const lines: Line[] = [];
await Promise.all(
  Array.from({ length: parallel }, async () => {
    for (let talk = waiting.shift(); talk !== undefined; talk = waiting.shift()) {
      await converse(talk, (line) => {
        lines.push(line);
        const { question, right, outcome, answer, look, page, said, ms } = line;
        console.log(`${right ? 'ok   ' : 'WRONG'} [${question.group}] ${question.ask}`);
        console.log(
          `      ${outcome} ${Math.round(ms / 100) / 10} s ${page}\n      ${answer}\n      ${look}`,
        );
        if (!right || env.PB_TRIAL_VERBOSE !== undefined) {
          for (const text of said)
            console.log(`      > ${text.replace(/\s+/g, ' ').slice(0, 1200)}`);
        }
      });
    }
  }),
);

const groups = [...new Set(lines.map(({ question }) => question.group))];
console.log(`\n${config.model}`);
for (const name of groups) {
  const of = lines.filter(({ question }) => question.group === name);
  console.log(`${name}: ${of.filter(({ right }) => right).length} of ${of.length}`);
}
console.log(`all: ${lines.filter(({ right }) => right).length} of ${lines.length}`);
