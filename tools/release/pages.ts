/**
 * The text of a release as Markdown: its section on the two releases pages of the user
 * documentation, and the GitHub release made from them. Nothing here needs an installed package, so
 * the job that edits a release runs it from a bare checkout.
 */
import type { Change } from './changes.ts';

export type Language = 'en' | 'uk';

export interface NotesItem {
  /** A name for a new feature; empty for a fix. */
  title: string;
  text: string;
  /** The pull requests the item rests on. */
  prs: number[];
}

/** What a model says about a release, before it becomes Markdown. */
export interface Notes {
  headline: string;
  /** What to do before the upgrade. */
  before: NotesItem[];
  items: (NotesItem & { area: string })[];
}

interface Release {
  version: string;
  date: string;
  changes: readonly Change[];
}

/** The parts of a farm, in the order the notes list them. A model picks one for each item. */
export const AREAS: Record<string, Record<Language, string>> = {
  queue: { en: '🗓️ Queue and starts', uk: '🗓️ Черга і старти' },
  printers: { en: '🖨️ Printers and cameras', uk: '🖨️ Принтери й камери' },
  filament: { en: '🧵 Filament and spools', uk: '🧵 Філамент і котушки' },
  plates: { en: '📐 Plates, files and slicers', uk: '📐 Плити, файли і слайсери' },
  orders: { en: '📦 Orders and parts', uk: '📦 Замовлення й деталі' },
  chats: { en: '💬 Chats and notifications', uk: '💬 Чати й сповіщення' },
  ai: { en: '🤖 Help from an AI', uk: '🤖 Допомога ШІ' },
  people: { en: '👥 People and access', uk: '👥 Люди й доступ' },
  screens: { en: '📱 App, phone and kiosk', uk: '📱 Застосунок, телефон і кіоск' },
  server: { en: '🛠️ Server and setup', uk: '🛠️ Сервер і налаштування' },
};

const WORDS: Record<Language, { before: string; new: string; fixed: string }> = {
  en: { before: '⚠️ Before you upgrade', new: '✨ New', fixed: '🔧 Fixed' },
  uk: { before: '⚠️ Перед оновленням', new: '✨ Нове', fixed: '🔧 Виправлено' },
};

const REPOSITORY = 'https://github.com/Obramko/plastic-barrel';
/** On the page of a release no model described; such a text is not folded into a release. */
const NOT_WRITTEN = '<!-- no text was written -->';

/** A model's words as Markdown that means the words themselves. Code spans stay as they are. */
function prose(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(`[^`]+`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .replace(/\s*[—–]\s*/g, ' - ')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/[\\`*_[\]~]/g, '\\$&'),
    )
    .join('');
}

const links = (prs: readonly number[]) =>
  prs.map((number) => `[#${number}](${REPOSITORY}/pull/${number})`).join(', ');

function itemLine({ title, text, prs }: NotesItem): string {
  const name = title === '' ? '' : `**${prose(title.replace(/[.:]$/, ''))}.** `;
  return `- ${name}${prose(text)} (${links(prs)})`;
}

const heading = ({ version, date }: Pick<Release, 'version' | 'date'>) => `## ${version} (${date})`;

/** One release on a page, as a model described it. */
export function releaseSection(notes: Notes, release: Release & { language: Language }): string {
  const { language, changes } = release;
  const words = WORDS[language];
  const features = new Set(changes.filter(({ type }) => type === 'feat').map((one) => one.number));
  const isNew = (item: NotesItem) => item.prs.some((number) => features.has(number));
  const blocks = [heading(release), prose(notes.headline)];
  const list = (title: string, items: readonly NotesItem[]) => {
    if (items.length > 0) blocks.push(title, items.map(itemLine).join('\n'));
  };
  list(`### ${words.before}`, notes.before);
  for (const [key, names] of Object.entries(AREAS)) {
    const items = notes.items.filter(({ area }) => area === key);
    if (items.length === 0) continue;
    blocks.push(`### ${names[language]}`);
    list(`#### ${words.new}`, items.filter(isNew));
    list(
      `#### ${words.fixed}`,
      items.filter((item) => !isNew(item)),
    );
  }
  return `${blocks.join('\n\n')}\n`;
}

/** One release on a page as the list of its changes, for when no model described it. */
export function plainSection(release: Release & { language: Language }): string {
  const intro = release.language === 'uk' ? 'Список змін англійською.\n\n' : '';
  const lines = release.changes.map(({ title, number }) =>
    number === null ? `- ${prose(title)}` : `- ${prose(title)} (${links([number])})`,
  );
  return `${heading(release)}\n\n${NOT_WRITTEN}\n\n${intro}${lines.join('\n')}\n`;
}

/** One release on the Ukrainian page when only the English text was written. */
export function untranslatedSection(release: Pick<Release, 'version' | 'date'>): string {
  const anchor = `${release.version.replaceAll('.', '')}-${release.date}`;
  return `${heading(release)}\n\n${NOT_WRITTEN}\n\nЦей реліз описано лише [англійською](../en/releases.md#${anchor}).\n`;
}

/** Where a release stands on a page, or null. */
function find(page: string, version: string): { start: number; end: number } | null {
  const start = page.search(new RegExp(`^## \\[?${version.replaceAll('.', '\\.')}[\\] ]`, 'm'));
  if (start < 0) return null;
  const next = page.slice(start + 3).search(/^## /m);
  return { start, end: next < 0 ? page.length : start + 3 + next };
}

/** The page with this release in place of the same version, or on top of the older ones. */
export function putRelease(page: string, section: string): string {
  const version = /^## (\S+)/.exec(section)?.[1] ?? '';
  const first = page.search(/^## /m);
  const top = first < 0 ? page.length : first;
  const { start, end } = find(page, version) ?? { start: top, end: top };
  return `${page.slice(0, start).trimEnd()}\n\n${section.trim()}\n\n${page.slice(end)}`.replace(
    /\n+$/,
    '\n',
  );
}

/** The text of a release on a page, without its heading; null when the page does not have it. */
export function takeRelease(page: string, version: string): string | null {
  const at = find(page, version);
  return at === null ? null : page.slice(at.start, at.end).replace(/^.*\n/, '').trim();
}

export interface ReleaseBodyInput {
  version: string;
  /** The release's text on each page, from `takeRelease`. */
  english: string | null;
  ukrainian: string | null;
  /** release-please's list, from `takeRelease` on CHANGELOG.md. */
  plain: string;
  /** The "Database migrations" section. */
  migrations: string;
}

const fold = (summary: string, text: string) =>
  `<details>\n<summary>${summary}</summary>\n\n${text}\n\n</details>`;

/** The text of the GitHub release. */
export function releaseBody(input: ReleaseBodyInput): string {
  const { version } = input;
  const written = (text: string | null) =>
    text === null || text.includes(NOT_WRITTEN) ? null : text;
  const english = written(input.english);
  const ukrainian = written(input.ukrainian);
  const blocks: string[] = [];
  if (english?.includes(`### ${WORDS.en.before}`)) {
    blocks.push(
      '> [!IMPORTANT]\n> This release needs an action before the upgrade; the notes start with it.\n> Перед оновленням на цей реліз треба дещо зробити; опис починається з цього.',
    );
  }
  if (english !== null) blocks.push(fold('🇬🇧 English', english));
  if (ukrainian !== null) blocks.push(fold('🇺🇦 Українською', ukrainian));
  blocks.push(
    english === null ? input.plain : fold('All changes', input.plain),
    input.migrations.trim(),
  );
  const docs = (language: Language, anchor: string) =>
    `${REPOSITORY}/blob/v${version}/docs/user/${language}/running-the-server/docker-compose.md#${anchor}`;
  blocks.push(`## ⬆️ How to upgrade

\`\`\`sh
docker compose run --rm -T app node packages/api/src/backup.ts backup - > before-upgrade.tar
cp docker-compose.yml docker-compose.before-upgrade.yml
curl -fLO ${REPOSITORY}/releases/download/v${version}/docker-compose.yml
docker compose pull
docker compose up -d --wait
\`\`\`

The first two lines are your way back. Full instructions: [English](${docs('en', 'upgrading')}), [українською](${docs('uk', 'оновлення')}).`);
  return `${blocks.join('\n\n')}\n`;
}
