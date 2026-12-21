import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { composeForRelease } from './compose-asset.ts';

const repositoryCompose = readFileSync(
  new URL('../../docker-compose.yml', import.meta.url),
  'utf8',
);

const catCompose = `services:
  app:
    build: .
    image: \${PB_IMAGE:-ghcr.io/cat-farm/plastic-barrel}:\${PB_IMAGE_TAG:-latest}
  nginx:
    build: deploy/nginx
    image: \${PB_IMAGE:-ghcr.io/cat-farm/plastic-barrel}-nginx:\${PB_IMAGE_TAG:-latest}
  db:
    image: postgres:18
`;

describe('composeForRelease', () => {
  it('pins the default tag to the release and drops the builds', () => {
    expect(composeForRelease(catCompose, '0.1.0')).toBe(`services:
  app:
    image: \${PB_IMAGE:-ghcr.io/cat-farm/plastic-barrel}:\${PB_IMAGE_TAG:-0.1.0}
  nginx:
    image: \${PB_IMAGE:-ghcr.io/cat-farm/plastic-barrel}-nginx:\${PB_IMAGE_TAG:-0.1.0}
  db:
    image: postgres:18
`);
  });

  it("turns the repository's own compose file into one that only pulls", () => {
    const release = composeForRelease(repositoryCompose, '0.2.0');
    expect(release).not.toMatch(/^\s+build:/m);
    expect(release).not.toContain('PB_IMAGE_TAG:-latest');
    const images = release.match(/^\s+image: .*plastic-barrel.*$/gm) ?? [];
    // app, nginx, telegram and google-chat
    expect(images).toHaveLength(4);
    for (const image of images) expect(image).toContain(`\${PB_IMAGE_TAG:-0.2.0}`);
  });

  it('keeps a pre-release version as it is', () => {
    expect(composeForRelease(catCompose, '0.2.0-rc.1')).toContain(`\${PB_IMAGE_TAG:-0.2.0-rc.1}`);
  });

  it('refuses a version that is not one', () => {
    expect(() => composeForRelease(catCompose, 'v0.1.0')).toThrow(/version/);
    expect(() => composeForRelease(catCompose, '')).toThrow(/version/);
  });

  it('refuses a file whose images do not default to latest', () => {
    const pinned = catCompose.replaceAll('PB_IMAGE_TAG:-latest', 'PB_IMAGE_TAG:-local');
    expect(() => composeForRelease(pinned, '0.1.0')).toThrow(/PB_IMAGE_TAG:-latest/);
  });

  it('drops a build written over several lines with everything under it', () => {
    const nested = catCompose.replace(
      '    build: .\n',
      '    build:\n      context: .\n      # The commit.\n      args:\n        PB_COMMIT: x\n',
    );
    expect(composeForRelease(nested, '0.1.0')).toBe(composeForRelease(catCompose, '0.1.0'));
  });
});
