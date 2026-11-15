# User documentation: design

Status: designed with the owner on 2026-11-15 for backlog F170. Values nobody ruled on are marked
**[default]**.

## Why

The manager grows every day (the scheduler, kiosks, personal slicer addresses, notifications), and the only
written guidance is for developers: `AGENTS.md`, `CONTRIBUTING.md`, the specs. A person who wants to run a
farm with it has `README.md`, three technical pages in `docs/deployment/` and two pages in `docs/guide/`
that sessions wrote next to their features. Nothing says what a plate is, what "Needs a check" asks of you,
or what the scheduler's shadow mode does.

## Readers

The first reader is a new farm owner who finds the project on GitHub: someone who runs Klipper printers,
can start a Docker Compose stack and wants to know whether the manager fits the farm, how to install it
and how to get from nothing to a first print. The people who work at a farm (visits, clearing plates, the
kiosk) are the second reader; the second batch of pages is for them.

Developers are not readers. Specs, ADRs, `docs/api/` and `docs/schema.md` stay where they are.

## Goals

- A new owner gets from the README to a first print using only `docs/user/`.
- Every page exists in English and Ukrainian, and the two say the same thing.
- A page names buttons and fields exactly as the screen shows them, in its own language.
- Screenshots come from a script, so retaking them all is one command.
- The pages keep up with the code because the session that changes a behaviour updates its page in the
  same pull request, and a check catches a translation that fell behind.

## Non-goals

- A documentation site for now. The files are written so a site can be built from them later (section 7).
- Help pages inside the app for now (section 7).
- Developer documentation, API reference, or a changelog.
- Video.

## Anti-goals

- Pages that describe the screen as it was a month ago. A wrong page is worse than none, because the
  reader trusts it.
- A Ukrainian page that is a loose retelling of the English one, or that uses different words for the
  buttons than the Ukrainian UI.
- Real products, customers, people or places in text or in screenshots (`AGENTS.md`).

## Approaches considered

| Where | Trade-off | Decision |
|---|---|---|
| Markdown in the repository | readable on GitHub with no build; no search, no menu | **now** |
| A site (VitePress, Starlight, MkDocs) built from the same files | search, navigation, a nicer look; needs a build, hosting and a public repository | **later**, once the repository is public |
| Help pages inside the app, `/help` with "?" links from screens | the help matches the installed version and works offline; needs product code | **later** |

The owner chose Markdown now and a site once the repository is public. Writing the pages so that both
later steps take them as they are costs nothing now.

| Source language | Trade-off | Decision |
|---|---|---|
| English, Ukrainian translated in the same pull request | matches the repository's prose, the UI's source strings and the GitHub reader | **chosen** |
| Ukrainian | easier for the owner to review; a GitHub reader gets a translation | no |
| Both as equals | nobody knows which is right when they disagree | no |

| Screenshots | Trade-off | Decision |
|---|---|---|
| None for now, a script later | smallest first plan; pages without pictures | no |
| A script in the first plan | pictures from day one; Playwright joins the repository | **chosen** |
| Taken by hand | quick; stale first and nobody notices | no |

| Keeping pages current | Trade-off | Decision |
|---|---|---|
| A rule for sessions and a check for translations and links | catches the mechanical part; content relies on the rule | **chosen** |
| The rule alone | translations fall behind silently | no |
| The rule, plus a check that fails when screen code changes without `docs/user/` changing | catches more, fires on every refactor and test change | no |

## 1. Layout

```
docs/user/
  README.md                         the table of contents, English, with a link to uk/README.md
  en/
    getting-started/
      overview.md                   what the manager is, how a farm day goes, the words
      install.md
      first-sign-in.md
      printers.md
      spoolman.md
      telegram-bot.md
      slicer-address.md             from docs/guide/slicer-upload.md
      first-print.md                from docs/guide/printing-from-the-manager.md
    daily-work/                     second batch
    scheduler/                      third batch
    settings/                       third batch
    running-the-server/
      docker-compose.md             from docs/deployment/
      file-storage.md               from docs/deployment/
      raspberry-pi.md               from docs/deployment/
  uk/
    README.md
    (the same paths as en/)
  screenshots/
    en/<shot>.png
    uk/<shot>.png
```

`docs/guide/` and `docs/deployment/` move into `docs/user/` and are gone afterwards. Links to them in
`README.md`, `CONTRIBUTING.md`, `docker-compose.yml` and `.env.example` follow. Specs and plans that name
the old paths are history and keep them.

`install.md` owns the first start (the `.env` secrets, the bootstrap admin, the first `docker compose up`).
`running-the-server/docker-compose.md` keeps everything else (HTTPS, the tunnel, sign-in limits, backups,
upgrades) and links to `install.md` for the first start, so the commands live in one place.

The repository `README.md` links to `docs/user/README.md` as the place to start.

## 2. Languages

- English is the source. A change goes into the English page first and into the Ukrainian page in the same
  pull request.
- Ukrainian pages take their words from the Ukrainian message catalog (`packages/web/src/i18n/locales/uk/`):
  a button is called what the Ukrainian screen calls it. Where the catalog has no word, the farm's
  settled terms apply: «плита» for plate, «обхід» for visit, «тека» for folder, «заборона зняття» for a
  hold and «блокування» for a block.
- Ukrainian pages address the reader with «ви», as the UI does.
- No Russian, ever (`AGENTS.md`).

### Translation stamp

Every Ukrainian page records which English text it translates, in its front matter:

```yaml
---
title: Встановлення
description: Як підняти менеджер у Docker Compose і зайти першим адміністратором.
translates: 9b1f0c3e2a7d4c5b8e6f1a2b3c4d5e6f7a8b9c0d
---
```

`translates` is the git blob id of the English file the translator worked from (`git hash-object
docs/user/en/getting-started/install.md`). Because it is a blob id, `git diff <old blob> <new blob>` shows
exactly what changed in English since the translation, even weeks later. `pnpm docs:user --stamp
<uk page>` writes the current id after a translation is updated.

## 3. How a page is written

- One page, one job, named by what the reader does: "Add a printer", not "Printers". The first paragraph
  says what the reader has at the end.
- Steps are numbered. Buttons, fields and tabs are bold and spelled exactly as on screen in the page's
  language: **Print**, **Checked**, **Go on to print**; «**Друкувати**», «**Перевірено**».
- A step that needs a permission names it and the roles that have it by default, as
  `docs/guide/slicer-upload.md` does today.
- Examples use the project's cats: printers such as Luna, the profile "Cat Tower 0.4", the cat wand toy and
  the laser mouse. Printer names stay the same in both languages, because the screenshots show the same
  farm in both **[default]**.
- Plain English for readers who learned it as a second language: short sentences, one idea each, no idioms.
- A page explains what the reader needs to act. How the server does it belongs in specs; the API belongs in
  `docs/api/`. A setup page may name an API call in one line, as the slicer page does.
- Front matter on every page: `title` and `description`, plus `translates` on Ukrainian pages. Links between
  pages are relative Markdown links to files (`../running-the-server/docker-compose.md`), which GitHub,
  VitePress and Starlight all follow.
- Every page goes through the `humanizer` and `avoid-ai-writing` passes (`CLAUDE.md`).

## 4. Screenshots

A script takes them: `pnpm docs:screenshots`, with `--only <shot>` (repeatable) for a few.

### What it runs

It starts what it needs on its own ports and leaves nothing behind:

1. A fresh database on the development PostgreSQL (`pnpm db:up` must be running), migrated, with the cat
   wand and laser mouse catalog from `seedDevelopment`, and dropped at the end.
2. The Moonraker simulator with printers named after cats.
3. The server with the built web app, `PB_PRINT_WRITE_HOSTS=127.0.0.1`, so it can only write to the
   simulator, and a docs admin account it signs in with.
4. Chromium in the official Playwright Docker image, at a version pinned in the repository, once per
   language. The language comes the same way it does for a person: the remembered choice (`pb.locale` in
   local storage) is set before the page loads.

The browser runs in the container on every machine (owner, 2026-11-15). Fonts and smoothing then come out
the same on a contributor's Mac and on the owner's Linux machine, so a pull request that changes one
screen brings only that screen's shots. Docker is already needed for the development database.

### The list of shots

`tools/doc-screenshots/shots.ts` lists every shot: its name (the file name), the route, the viewport, an
optional element to crop to, and the steps that bring the farm into the state the shot shows (a printer
that needs a check, a dialog open, a plate waiting). A step is code against the simulator, the API or the
page.

- Viewports: **desktop** 1440×900 for setup and settings pages, **phone** 390×844 for daily work
  **[default]**. A shot crops to the element when the whole screen would bury the point.
- Light theme **[default]**.
- Every shot exists in both languages, `screenshots/en/<name>.png` and `screenshots/uk/<name>.png`.
- The data on screen is the cat catalog and cat printers. A shot never shows a real farm.

### Stable files

A second run on unchanged code writes no file, so retaking does not bloat the history. The browser clock
is fixed (Playwright's clock), the simulator's prints are set to fixed progress, and the script compares
the new picture with the file on disk and writes only when they differ by more than a tiny tolerance for
anti-aliasing **[default]**; a changed word on a button is always over it. How it gets the server-side times
(a remaining time, "2 min ago") to hold still is left to the builder; masking them is the last resort.

PNG, compressed losslessly **[default]**. The check (section 5) warns about a shot over 400 KB
**[default]**.

### Using a shot

```markdown
![Luna's page with "Needs a check" and the Checked button](../../screenshots/en/printer-needs-check.png)
```

The alt text says what the reader should see. A Ukrainian page uses the `uk/` file.

## 5. Keeping pages current

### The rule

A new section in `AGENTS.md`, also named in the coordinator's session brief:

- A change a farm owner or operator can see (a screen, a button, a setting, a message, a bot reply, a
  behaviour) updates the `docs/user/` page that describes it, in English and Ukrainian, in the same pull
  request, and retakes the shots that show it with `pnpm docs:screenshots --only …`.
- A new feature whose page belongs to a batch not yet written says so in the pull request instead.
- A change to shared layout (the navigation, tokens, the page frame) retakes every shot.

The pull request template gets a "User documentation" item: the pages changed, or "no user-visible
change".

### The check

`pnpm docs:user --check`, added to `pnpm check` and `pnpm check:changed`. It needs no database and runs in
about a second. It fails when:

- an English page has no Ukrainian page at the same path, or a Ukrainian page has no English one;
- a Ukrainian page's `translates` is not the blob id of its English page as it is now; the message names
  both ids and the `git diff` command that shows what changed;
- a page has no `title` or `description`;
- a relative link points at a file that does not exist, or an image under `screenshots/` is missing;
- a page links an image of the other language (`screenshots/uk/` from an English page);
- a shot in `shots.ts` has no file in either language, or a file in `screenshots/` has no shot.

It warns about a shot over the size limit. It does not try to judge whether the text is still true; that
is the rule's job.

## 6. Pages

The first batch takes a new owner to a first print. Each later batch is its own pull request.

| Batch | Pages |
|---|---|
| 1. Getting started | overview and words, install, first sign-in and the farm, printers, Spoolman, Telegram bot, slicer address, first print |
| 2. Daily work | the next visit and the walk, clearing a plate and checks, repeat, breaks and "I'm going", the kiosk |
| 3. Running the farm | the scheduler (off, shadow, on, and what its decisions mean), settings and levels, roles and permissions, backup and restore, when something goes wrong |
| Running the server | docker-compose, file storage, Raspberry Pi: moved and translated with batch 1 |

Spoolman and the Telegram bot are full pages in batch 1; a farm can skip them, and the pages say so.

## 7. Later

- **A site**, once the repository is public: a generator that reads `docs/user/` as it is, with English and
  Ukrainian as its two locales and search. VitePress and Starlight both fit a Node repository; the choice
  is made then.
- **Help inside the app**: the server serves the pages of its own version at `/help`, and screens get a
  "?" that opens the page about them. The front matter and the relative links are what make that possible
  without rewriting the pages.

### Pages about other programs

The Telegram bot and slicer pages describe screens of other programs, which the script cannot reach. They
stay text only **[default]**: a hand-taken picture of another program goes stale with nobody noticing,
which is what the script exists to prevent.

## 8. Install from source for now

`docker-compose.yml` builds the images on the machine that runs it, and there are no public images yet, so
`install.md` takes the reader through building from a clone **[default]**. When public images exist, the
page switches to pulling them (`PB_IMAGE`, `PB_IMAGE_TAG`), with the registry name the project publishes
under.

## Left to the builder

- The checker's code and where it lives (`tools/user-docs/` is the obvious place).
- How the screenshot script starts the simulator and the server (reusing `tools/dev-sim` and the test
  support code is expected) and how it holds server-side times still.
- The exact shots for batch 1, chosen while writing the pages: only where a picture shows something the
  text cannot, a handful per page at most.
- Whether `--only` also accepts a route.
- How the browser in the container reaches the server on the host (`--network host` on Linux,
  `host.docker.internal` on a Mac) and the exact tolerance of the comparison.
