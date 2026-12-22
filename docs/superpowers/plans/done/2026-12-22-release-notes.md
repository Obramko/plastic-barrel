# Release notes plan

Spec: `docs/superpowers/specs/2026-12-22-release-notes-design.md`. Each step starts with its failing test.

1. **Changes** (`tools/release/changes.ts`). `parseChanges` turns `git log` into the `feat`, `fix`, `perf`
   and `revert` changes with number, type, breaking mark and a title without plan numbers. `cleanDescription`
   drops checklists, comments and the AI disclosure. `readDescriptions` asks GitHub for them.
2. **Pages** (`tools/release/pages.ts`). `releaseSection` and `plainSection` write one release,
   `putRelease` puts it on top of a page or in place of the same version, `takeRelease` reads it back,
   `releaseBody` puts the GitHub text together. No dependencies, so the release job needs no install.
3. **Writer** (`tools/release/writer.ts`). The two prompts, the checks of the answers and one more attempt,
   against the `TextModel` port with a fake.
4. **Commands.** `tools/release/notes.ts` writes the pages or prints them; `tools/release/body.ts` prints the
   GitHub text.
5. **Docs checker.** The releases pages compare their versions instead of the stamp. The two pages with
   `0.1.0`, and their lines in both tables of contents.
6. **Workflow.** `write-notes` and `commit-notes` after release-please, `release-text` in place of
   `migration-notes`, the `trial` input. `CONTRIBUTING.md`.
7. **Try it** on the range of `v0.1.0` with a free model, then with Claude through a trial run. Build the docs
   site with the result.
