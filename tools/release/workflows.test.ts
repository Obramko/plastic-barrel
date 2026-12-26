import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = (name: string) => readFileSync(`${root}.github/workflows/${name}`, 'utf8');
/** A top-level block of a workflow, without its comments. */
const block = (text: string, key: string) =>
  (new RegExp(`^${key}:\\n((?:[ #].*\\n|\\n)+)`, 'm').exec(text)?.[1] ?? '').replace(
    /^\s*#.*\n/gm,
    '',
  );
/** What starts a workflow. */
const events = (text: string) =>
  [...block(text, 'on').matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name);

// Each text costs money, so a push to main must have no way to the model.
describe('the workflow that writes the text of a release', () => {
  const notes = workflow('release-notes.yml');

  it('is the only one with the key of the model', () => {
    const withKey = readdirSync(`${root}.github/workflows`).filter((name) =>
      workflow(name).includes('secrets.ANTHROPIC_API_KEY'),
    );
    expect(withKey).toEqual(['release-notes.yml']);
  });

  it('starts from "Ready for review" or by hand, never from a push or another workflow', () => {
    expect(events(notes)).toEqual(['pull_request', 'workflow_dispatch']);
    expect(block(notes, 'on')).toContain('types: [ready_for_review]');
  });

  it('keeps the key away from the job that can write', () => {
    const [, writer = '', committer = ''] = block(notes, 'jobs').split(/^ {2}[\w-]+:\n/m);
    expect(writer).toContain('secrets.ANTHROPIC_API_KEY');
    expect(writer).not.toMatch(/: write$/m);
    expect(committer).toContain('contents: write');
    expect(committer).not.toContain('secrets.');
  });

  it('takes only the pull request of release-please in this repository', () => {
    const config = JSON.parse(readFileSync(`${root}release-please-config.json`, 'utf8'));
    expect(config['draft-pull-request']).toBe(true);
    const branch = `release-please--branches--main--components--${config.packages['.']['package-name']}`;
    expect(notes).toContain(`github.head_ref == '${branch}'`);
    expect(notes).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(notes).toContain("github.event.pull_request.user.login == 'github-actions[bot]'");
  });
});
