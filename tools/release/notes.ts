/**
 * Writes the text of the next release into the releases pages of the user documentation (release
 * notes spec, docs/superpowers/specs/2026-12-22-release-notes-design.md):
 *
 *   node tools/release/notes.ts --version 0.2.0 --date 2027-01-10 --out <folder> [--from <ref>] [--to <ref>]
 *
 * `--from` is the previous release, by default the newest tag before `--to`. The folder gets
 * `en/releases.md`, `uk/releases.md`, `release.md`, the GitHub release as it will look, and
 * `remarks.md`, what the owner should know about the text. The model is `MODEL` with
 * ANTHROPIC_API_KEY. PB_NOTES_URL, PB_NOTES_MODEL and PB_NOTES_KEY name an OpenAI-compatible one
 * instead, for a try. GITHUB_TOKEN reads the pull requests.
 *
 * It ends well without a model too: the pages then list the changes, and a warning says why.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { textModelFor } from '@plastic-barrel/adapter-ai';
import type { TextModel } from '@plastic-barrel/core';
import { type Change, LOG_FORMAT, parseChanges, readDescriptions } from './changes.ts';
import {
  plainSection,
  putRelease,
  releaseBody,
  releaseSection,
  takeRelease,
  untranslatedSection,
} from './pages.ts';
import { appNames, translateNotes, writeNotes } from './writer.ts';

/** The Claude model that writes the notes. */
const MODEL = 'claude-sonnet-5-6';

interface DescribeInput {
  version: string;
  date: string;
  changes: readonly Change[];
  descriptions: () => Promise<Map<number, string>>;
  /** Null without a key. */
  model: TextModel | null;
  modelName: string;
  /** The web app's Ukrainian message catalog. */
  catalog: string;
}

interface Described {
  /** The release's section on each page. */
  english: string;
  ukrainian: string;
  /** Why a text was not written. */
  warnings: string[];
  remarks: string[];
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Never throws: without a usable text the pages get the plain list. */
export async function describeRelease(input: DescribeInput): Promise<Described> {
  const { model, changes, descriptions } = input;
  const plain = (warning: string): Described => ({
    english: plainSection({ ...input, language: 'en' }),
    ukrainian: plainSection({ ...input, language: 'uk' }),
    warnings: [`The release gets the plain list of changes. ${warning}`],
    remarks: [],
  });
  if (model === null) return plain('There is no ANTHROPIC_API_KEY.');
  try {
    const { notes, leftOut } = await writeNotes(model, {
      changes,
      descriptions: await descriptions(),
    });
    const english = releaseSection(notes, { ...input, language: 'en' });
    const remarks = [
      `Written by an AI (${input.modelName}) from the pull requests of this release.`,
    ];
    if (leftOut.length > 0)
      remarks.push(`Left out of the text: ${leftOut.map((number) => `#${number}`).join(', ')}.`);
    try {
      const translated = await translateNotes(model, notes, appNames(english, input.catalog));
      const ukrainian = releaseSection(translated, { ...input, language: 'uk' });
      return { english, ukrainian, warnings: [], remarks };
    } catch (error) {
      const warnings = [`The release has no Ukrainian text. ${reason(error)}`];
      return { english, ukrainian: untranslatedSection(input), warnings, remarks };
    }
  } catch (error) {
    return plain(reason(error));
  }
}

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

/** The newest release tag before `to`, or the commit release-please starts counting from. */
function previousRelease(to: string): string {
  const tags = git('tag', '--merged', to, '--list', 'v*', '--sort=-v:refname').split('\n');
  const [newest] = tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  if (newest !== undefined) return newest;
  return JSON.parse(readFileSync('release-please-config.json', 'utf8'))['bootstrap-sha'];
}

function chosenModel(env: NodeJS.ProcessEnv): TextModel | null {
  if (env.PB_NOTES_URL !== undefined) {
    return textModelFor({
      kind: 'openai',
      baseUrl: env.PB_NOTES_URL,
      model: env.PB_NOTES_MODEL ?? '',
      key: env.PB_NOTES_KEY ?? null,
    });
  }
  if (!env.ANTHROPIC_API_KEY) return null;
  return textModelFor({
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: MODEL,
    key: env.ANTHROPIC_API_KEY,
  });
}

/** Logs what each request used, so a run shows what a release costs. */
const counted = (model: TextModel): TextModel => ({
  complete: (prompt, options) =>
    model.complete(prompt, {
      ...options,
      onUsage: ({ input, output }) => console.log(`Tokens: ${input} in, ${output} out`),
    }),
});

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      date: { type: 'string' },
      out: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string', default: 'HEAD' },
    },
  });
  const { version, date, out, to } = values;
  if (version === undefined || date === undefined || out === undefined) {
    console.error(
      'Usage: node tools/release/notes.ts --version <x.y.z> --date <yyyy-mm-dd> --out <folder> [--from <ref>] [--to <ref>]',
    );
    process.exit(2);
  }
  const from = values.from ?? previousRelease(to);
  const changes = parseChanges(git('log', `--format=${LOG_FORMAT}`, `${from}..${to}`, '--'));
  const numbers = changes.flatMap(({ number }) => (number === null ? [] : [number]));
  const model = chosenModel(process.env);
  const made = await describeRelease({
    version,
    date,
    changes,
    model: model && counted(model),
    modelName: process.env.PB_NOTES_MODEL ?? MODEL,
    catalog: readFileSync('packages/web/src/i18n/locales/uk/messages.po', 'utf8'),
    descriptions: () =>
      readDescriptions(numbers, {
        repository: process.env.GITHUB_REPOSITORY ?? 'Obramko/plastic-barrel',
        token: process.env.GITHUB_TOKEN ?? '',
      }),
  });

  const save = (path: string, text: string) => {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), text);
  };
  for (const [language, section] of [
    ['en', made.english],
    ['uk', made.ukrainian],
  ] as const) {
    const page = `${language}/releases.md`;
    save(page, putRelease(readFileSync(join('docs/user', page), 'utf8'), section));
  }
  save(
    'release.md',
    releaseBody({
      version,
      english: takeRelease(made.english, version),
      ukrainian: takeRelease(made.ukrainian, version),
      plain: takeRelease(plainSection({ version, date, changes, language: 'en' }), version) ?? '',
      migrations: '## Database migrations\n\nThe list is added when the release is made.',
    }),
  );

  console.log(`${changes.length} changes since ${from}`);
  for (const warning of made.warnings) {
    console.log(`::warning title=Release notes::${warning.replace(/\s+/g, ' ')}`);
  }
  for (const remark of made.remarks) console.log(remark);
  save('remarks.md', [...made.warnings.map((one) => `⚠️ ${one}`), ...made.remarks].join('\n\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
