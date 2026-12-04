# README, SECURITY.md and the docs site: plan

Piece P34 of `docs/superpowers/plans/2026-11-29-public-release.md`; spec
`docs/superpowers/specs/2026-11-29-public-release-design.md` section 10.

**Goal:** a stranger finds out what the manager is and installs it from the README; the user documentation
in `docs/user` is a website in English and Ukrainian, on GitHub Pages and inside the image at `/docs`, one
click from the app's menu.

**Generator:** VitePress. It runs on the Node toolchain the repository already has, reads the Markdown as it
is (relative `.md` links, front matter, images next to the pages), has locales and a local search that works
offline inside the image, and takes the base path per build (`--base /docs/` for the image, the Pages path
for GitHub Pages). Starlight would do as well but brings Astro; MkDocs brings Python.

## Tasks

1. **The site package.** `packages/docs-site`: VitePress with `srcDir` at `docs/user`. `README.md` and
   `uk/README.md` become the two home pages; the sidebar of each language is read from its README's
   headings and numbered lists, so the table of contents stays the one source. Test first: the sidebar
   parser on a README with a heading, a numbered list and a plain list. `pnpm build:docs` builds into
   `packages/docs-site/dist` with base `/docs/`.
2. **The server serves it.** `registerDocsSite` serves the built site at `/docs/`: `/docs` redirects to
   `/docs/`, a folder serves its `index.html`, a page without `.html` serves the page, a missing one gets
   the site's `404.html` with status 404 (never the app's `index.html`), hashed assets are cached for good.
   Registered when the build is there, like the web app. Tests first.
3. **The service worker leaves `/docs` alone.** Today it answers every navigation with the app shell and
   keeps the newest HTML page as the shell, so a docs page would become the app. Test first.
4. **A "Help" item in the menu.** In the sidebar under the account and in the phone's menu page; it opens
   the site in the person's language in a new tab. Test first; `pnpm i18n:extract`; English and Ukrainian.
5. **The image.** The build stage builds the site; the runtime stage copies `packages/docs-site/dist`.
6. **The Pages workflow.** `.github/workflows/docs.yml`: builds on pull requests that touch the docs;
   builds with the Pages base path and deploys on a published release and by hand. It never enables Pages
   or changes a setting: the owner turns Pages on before the release.
7. **README and SECURITY.md.** The README for a stranger: what it is, for whom, a screenshot, install in
   ten minutes, links. The install steps that depend on the published images (P32) are marked for the
   coordinator. `SECURITY.md`: how to report a vulnerability (GitHub private reporting), what is in scope,
   which versions get fixes. `humanizer` and `avoid-ai-writing` over both.
8. **User docs.** The overview page in both languages says where the help is (the menu item, `/docs`).
