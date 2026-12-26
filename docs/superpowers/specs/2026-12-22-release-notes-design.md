# Release notes written by a model

Status: built. The owner answered the design questions on 22 December 2026; section 7 lists what was
decided without them. On 26 December 2026 the owner asked for the text to be written once, when a release is
made: until then every push to `main` that changed the release pull request wrote it again, 21 times in four
days. Sections 3, 5 and 6 describe the new way.

## 1. Goal

release-please lists the titles of merged pull requests. A farm owner who reads "one copy of a plate
version's gcode (12.4bm)" cannot tell whether it concerns them. From the release after `v0.1.0` on, a model
(`MODEL` in `tools/release/notes.ts`) writes the notes in English and Ukrainian: what is new and why it matters, with what to
do before the upgrade first.

The text appears in three places: the GitHub release, the documentation site and `/docs` inside the app. The
notes of `v0.1.0` stay "First public release" and "Перший публічний реліз".

## 2. What a reader sees

One page in each language, `docs/user/en/releases.md` and `docs/user/uk/releases.md`, lists every release,
newest first. A release has two levels of groups: the part of the farm, then what is new and what is fixed.

```markdown
## 0.2.0 (2027-01-10)

The queue now prefers a printer that already has the right filament.

### ⚠️ Before you upgrade

- Add `PB_CAMERA_URL` to `.env` if the camera runs on another computer. ([#161](...))

### 🗓️ Queue and starts

#### ✨ New

- **Filament decides the printer.** A plate goes to a printer that already has its colour, so spools
  change less often. ([#158](...))

#### 🔧 Fixed

- A copied row keeps its colours. ([#160](...))
```

An empty group is left out. The parts of the farm are a fixed list in `tools/release/pages.ts`, so every
release has the same headings in the same order. The GitHub release holds, in this order:

1. one line in both languages when the release needs an action before the upgrade;
2. the English text, folded under "🇬🇧 English";
3. the Ukrainian text, folded under "🇺🇦 Українською";
4. release-please's list, folded under "All changes";
5. the "Database migrations" section;
6. "How to upgrade": the backup, the new compose file and the restart as commands, and links to the full
   instructions in both languages.

`CHANGELOG.md` keeps the plain list. release-please owns that file.

## 3. When the text is written

The image and the site are built from the release's tag, so the pages must be in the code before the tag. They
are committed to the release pull request:

1. A push to `main` runs release-please (`release.yml`). It opens the release pull request as a draft. When it
   opens or updates that pull request it replaces the branch, and `prs_created` is true.
2. The `start-over` job then makes the pull request a draft again if it was not one, commits the plain list of
   changes to the two pages (`tools/release/plain.ts`) and says in a comment how the text gets written. It
   asks no model.
3. To release, the owner presses "Ready for review". That starts `release-notes.yml`: one job reads the
   commits since the last release and the descriptions of their pull requests, asks the model and leaves the
   two pages as an artifact. Another commits them to the release branch and puts the release text, as it will
   look on GitHub, into the same comment.
4. The owner reads it and edits the two pages in the pull request if needed. Merging approves the text.
5. After the merge the release is made as before. A job builds its text from the two pages at the tag.

`draft-pull-request` in `release-please-config.json` only counts when release-please opens a pull request. It
leaves the state of an open one alone, so `start-over` has to change it.

What happens at the edges:

- **A `feat` or `fix` reaches `main` after "Ready for review".** release-please replaces the branch, and the
  text and the owner's edits are gone. The pull request is a draft again, and a text still being written is
  cancelled. Nothing asks the model until the owner presses the button again.
- **A `docs` or `ci` commit reaches `main`.** The pull request stays as it is on the day release-please last
  updated it. On a later day the date in its description changes, and release-please replaces the branch as
  above. So press the button on the day of the release.
- **The release is merged before the text is there.** The pages hold the plain list, and the GitHub release
  shows release-please's list, the migrations and how to upgrade. The text that comes too late is not
  committed.
- **The text has to be written again.** "Convert to draft", then "Ready for review". It replaces the owner's
  edits, which stay in the history of the branch.
- **A run fails or is cancelled.** The pages keep the plain list and the pull request shows the failed run.
  Start the run again, or use the two buttons. A run started again after the merge, or while the pull request
  is a draft, stops before it asks the model.

The release pull request's description is left alone: a changed description would make release-please rewrite
the branch on every push.

## 4. How the text stays true

The model gets the title and description of each `feat`, `fix`, `perf` and `revert` pull request, without plan
numbers and checklists. It answers with JSON: a headline, what to do before the upgrade, and items, each with
its part of the farm and its pull requests. Code writes the Markdown.

- An item names at least one pull request, and every number belongs to the release.
- "New" or "Fixed" comes from the type in the pull request's title. The model does not choose it.
- A pull request marked as a breaking change must be among the things to do before the upgrade.
- The text may hold no address, link, HTML or issue number. The code writes the links, and escapes what
  Markdown, HTML or the site's templates would read as markup.
- The Ukrainian text is a translation of the English strings, in further requests of thirty strings each, so
  both pages have the same items and links. An answer must have every string, and a number that changed is
  asked for once more. Names of buttons and pages come from the web app's Ukrainian catalog.
- `NO_RUSSIAN_RULE` is in both prompts and `inRussian` checks both answers.

An answer that breaks a rule is asked for once more, with the reasons. A dash that is still there becomes a
hyphen. The comment names the pull requests
the text leaves out.

## 5. When the model fails

A release never fails because of the model, and never waits for it. Without a key, after two failed requests or
two bad answers, both pages get the plain list of titles, and the workflow shows a warning that says why. When
only the translation fails, the English text stays and the Ukrainian page says that this release is described in
English, with a link. If the pages are missing at the tag, the release gets the plain list, the migrations and
how to upgrade.

## 6. Security

Descriptions of pull requests are untrusted input. The model has no tools, its answer is data that code
checks, and a changed answer can at worst say something wrong about a named pull request, which the owner
reads before merging.

The secret `ANTHROPIC_API_KEY` is in one job of `release-notes.yml`, which can only read the repository. The
job that pushes has no key. `release.yml` does not know the key, so a push to `main` cannot reach the model;
`tools/release/workflows.test.ts` keeps it that way.

`release-notes.yml` runs on `pull_request`, for which GitHub gives a fork no secrets and a read-only token. The
job also asks for this repository, the branch of release-please and `github-actions[bot]` as the author, so
another pull request does not start it. It runs the code of the release branch, which only people with write
access can change. `pull_request_target` is not used. Only a person can start the text: what a workflow does
with `GITHUB_TOKEN`, such as making the pull request a draft, does not start it.

## 7. Decided alone

- The page is called `releases.md` and sits outside the three chapters. Questions to the documentation search
  the chapters only: an old release's note would compete with the page that describes the farm today.
- The two pages have no `translates` stamp. Both are written together, and a stamp would fail each time the
  owner edits the English one. `pnpm docs:user --check` compares the releases they list instead.
- The list comes from the commits since the last tag, the same ones release-please reads.
- A trial, `release-notes.yml` run by hand, writes the notes for a range of commits into the workflow's
  summary. It changes nothing.
- The text has a workflow of its own. In `release.yml` a "Ready for review" would share the queue of the
  releases, where a newer run pushes out a waiting one.
