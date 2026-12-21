import { describe, expect, it } from 'vitest';
import { BUILD_ID_FILE, buildId, resolveBuildId } from './build-id.ts';

const at = () => Date.UTC(2026, 11, 21, 9, 30);
const stamp = at().toString(36);

describe('the build id', () => {
  it('is the commit the image build names', () => {
    expect(resolveBuildId({ commit: ' 3f1da0ab ', git: () => null, now: at })).toBe('3f1da0ab');
  });

  it('is the checked-out commit when none is named', () => {
    const git = () => ({ sha: '0a1b2c3d4e5f', dirty: false });
    expect(resolveBuildId({ commit: '', git, now: at })).toBe('0a1b2c3d4e5f');
  });

  it('changes with every build of a tree with changes', () => {
    const git = () => ({ sha: '0a1b2c3d4e5f', dirty: true });
    expect(resolveBuildId({ commit: undefined, git, now: at })).toBe(`0a1b2c3d4e5f-${stamp}`);
  });

  it('is a time stamp where there is no git', () => {
    expect(resolveBuildId({ commit: undefined, git: () => null, now: at })).toBe(`local-${stamp}`);
  });
});

describe('the build id plugin', () => {
  it('gives the bundle the id and writes it next to the page', () => {
    const plugin = buildId('whiskers-1');
    const config = (plugin.config as () => { define: Record<string, string> })();
    expect(config.define['import.meta.env.VITE_PB_BUILD_ID']).toBe('"whiskers-1"');
    const emitted: unknown[] = [];
    (plugin.generateBundle as (this: unknown) => void).call({
      emitFile: (file: unknown) => emitted.push(file),
    });
    expect(emitted).toEqual([{ type: 'asset', fileName: BUILD_ID_FILE, source: 'whiskers-1\n' }]);
  });
});
