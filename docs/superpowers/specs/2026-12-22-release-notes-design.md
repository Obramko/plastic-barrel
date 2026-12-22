# Release notes written by a model

Status: built. The owner answered the design questions on 22 December 2026; section 7 lists what was
decided without them.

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

1. A push to `main` runs release-please. When it opens or updates the release pull request, it replaces the
   branch, and `prs_created` is true.
2. The next job reads the commits since the last release and the descriptions of their pull requests, asks the
   model and leaves the two pages as an artifact.
3. Another job commits the pages to the release branch and updates one comment on the pull request with the
   release text as it will look on GitHub.
4. The owner reads it and edits the two pages in the pull request if needed. Merging approves the text.
5. After the merge the release is made as today. A job builds its text from the two pages at the tag.

A later `feat` or `fix` on `main` makes release-please replace the branch, so the text is written again and the
owner's edits are lost. Edit right before the merge. The release pull request's description is left alone: a
changed description would make release-please rewrite the branch on every push.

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

A release never fails because of the model. A merge right after a push can wait some minutes for the text of
that push. Without a key, after two failed requests or two bad answers, both pages get the plain list of
titles, and the workflow shows a warning that says why. When only the translation fails, the English text stays
and the Ukrainian page says that this release is described in English, with a link. If the pages are missing at
the tag, the release gets the plain list, the migrations and how to upgrade.

## 6. Security

Descriptions of pull requests are untrusted input. The model has no tools, its answer is data that code
checks, and a changed answer can at worst say something wrong about a named pull request, which the owner
reads before merging.

`release.yml` runs on a push to `main` or by hand, never for a pull request, so a fork cannot reach the
secret `ANTHROPIC_API_KEY`. The job that holds the key can only read the repository. The job that pushes has
no key.

## 7. Decided alone

- The page is called `releases.md` and sits outside the three chapters. Questions to the documentation search
  the chapters only: an old release's note would compete with the page that describes the farm today.
- The two pages have no `translates` stamp. Both are written together, and a stamp would fail each time the
  owner edits the English one. `pnpm docs:user --check` compares the releases they list instead.
- The list comes from the commits since the last tag, the same ones release-please reads.
- A run by hand with `trial` set writes the notes for a range of commits into the workflow's summary. It
  changes nothing.
