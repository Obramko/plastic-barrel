import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { REWRITES, siteHref } from '../src/links.ts';
import { screenshotList } from '../src/screenshots.ts';
import { sidebarFromContents } from '../src/sidebar.ts';
import { githubSlug } from '../src/slug.ts';

// The site is docs/user as it is: the pages, their screenshots and the two READMEs that list them.
const srcDir = fileURLToPath(new URL('../../../docs/user', import.meta.url));
// Vite resolves the pages' imports from docs/user, outside this package, where pnpm puts no Vue.
const vue = dirname(fileURLToPath(import.meta.resolve('vue/package.json')));
const contents = (file: string) => readFileSync(`${srcDir}/${file}`, 'utf8');

export default defineConfig({
  title: 'Plastic Barrel',
  srcDir,
  outDir: 'dist',
  // Addresses without .html; GitHub Pages and the farm's server both find the page.
  cleanUrls: true,
  lastUpdated: false,
  appearance: 'dark',
  vite: {
    resolve: { alias: [{ find: /^vue(?=$|\/)/, replacement: vue }] },
    plugins: [screenshotList(srcDir)],
  },
  rewrites: REWRITES,
  // The site's data and the map of page bundles go in a file of their own instead of a script in
  // every page, so the pages' inline scripts stay the same few the server's CSP allows by hash.
  metaChunk: true,
  markdown: {
    anchor: { slugify: githubSlug },
    config(md) {
      md.core.ruler.push('pb-site-links', (state) => {
        const page: string | undefined = state.env.realPath ?? state.env.path;
        if (page === undefined) return;
        for (const token of state.tokens) {
          for (const child of token.children ?? []) {
            if (child.type !== 'link_open') continue;
            const href = child.attrGet('href');
            if (href !== null) child.attrSet('href', siteHref(href, page, srcDir));
          }
        }
      });
    },
  },
  locales: {
    root: {
      label: 'English',
      lang: 'en',
      description: 'How to run a 3D-printer farm with Plastic Barrel.',
      themeConfig: {
        sidebar: sidebarFromContents(contents('README.md'), ''),
      },
    },
    uk: {
      label: 'Українська',
      lang: 'uk',
      description: 'Як вести ферму 3D-принтерів у Plastic Barrel.',
      themeConfig: {
        sidebar: sidebarFromContents(contents('uk/README.md'), 'uk/'),
        outline: { label: 'На цій сторінці' },
        docFooter: { prev: 'Попередня', next: 'Наступна' },
        darkModeSwitchLabel: 'Вигляд',
        lightModeSwitchTitle: 'Світлий вигляд',
        darkModeSwitchTitle: 'Темний вигляд',
        sidebarMenuLabel: 'Меню',
        returnToTopLabel: 'Нагору',
        langMenuLabel: 'Мова',
        notFound: {
          title: 'СТОРІНКУ НЕ ЗНАЙДЕНО',
          quote: 'Такої сторінки в документації немає.',
          linkLabel: 'на головну',
          linkText: 'На головну',
        },
      },
    },
  },
  themeConfig: {
    search: {
      provider: 'local',
      options: {
        locales: {
          uk: {
            translations: {
              button: { buttonText: 'Пошук', buttonAriaLabel: 'Пошук' },
              modal: {
                displayDetails: 'Докладніше',
                resetButtonTitle: 'Очистити',
                backButtonTitle: 'Закрити пошук',
                noResultsText: 'Нічого не знайдено',
                footer: {
                  selectText: 'відкрити',
                  navigateText: 'перейти',
                  closeText: 'закрити',
                },
              },
            },
          },
        },
      },
    },
  },
});
