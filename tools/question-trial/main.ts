// Runs the questions of `questions.ts` through both requests of a model and says which answers are
// right: `node tools/question-trial/main.ts`. The farm is made up. Set PB_TRIAL_URL, PB_TRIAL_MODEL,
// PB_TRIAL_KIND (`openai` or `anthropic`) and PB_TRIAL_KEY for another provider than Kilo's free
// model, PB_TRIAL_PARALLEL for how many conversations run at once and PB_TRIAL_ONLY for a part of the
// questions’ text, PB_TRIAL_GROUP for one group of them, PB_TRIAL_LIMIT_S for a slow model at home.
// Use it after a change of the prompts, and `pnpm build:docs` first for answers with pictures.
import { fileURLToPath } from 'node:url';
import { type AnswerPart, FakeClock, inRussian, type Language } from '@plastic-barrel/core';
import type { Principal } from '../../packages/api/src/auth/plugin.ts';
import { QuestionDesk, type QuestionDeskDeps } from '../../packages/api/src/questions/desk.ts';
import { subjectFacts } from '../../packages/api/src/questions/facts.ts';
import { loadPages, loadScreenshots } from '../../packages/api/src/questions/pages.ts';
import { CLEARED, NOW, readFarm } from './farm.ts';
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

/** Every question of one conversation through a desk of its own; tells what the model said. */
async function converse(talk: readonly TrialQuestion[], report: (line: Line) => void) {
  let said: string[] = [];
  const desk = new QuestionDesk({
    connections: { connectionFor: async () => connection },
    keys: { recordCheck: async () => {} },
    fetchFn: async (input, init) => {
      const response = await fetch(input, init);
      said.push(await response.clone().text());
      return response;
    },
    limitMs: Number(env.PB_TRIAL_LIMIT_S ?? 60) * 1000,
    clock: new FakeClock(NOW),
    pages,
    screenshots,
    routes: ROUTES,
    facts,
    subjectFacts: subjectFacts(facts),
    takeShot: async () => ({ image: 'data:,', width: null, height: null }),
    limits: async () => ({ perPersonHour: 1000, perFarmDay: 1000 }),
    allowsPhotos: async () => false,
    onError: (error, what) => console.error(what, error),
  });
  for (const question of talk) {
    said = [];
    const language: Language = /[а-яіїєґ]/i.test(question.ask) ? 'uk' : 'en';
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
      said,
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

const { PB_TRIAL_ONLY: only, PB_TRIAL_GROUP: group } = env;
const chosen = QUESTIONS.filter(
  (one) =>
    (only === undefined || one.ask.includes(only)) && (group === undefined || one.group === group),
);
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
