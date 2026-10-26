import { describe, expect, it } from 'vitest';
import { isBinaryConfigFile } from './host.ts';

describe('isBinaryConfigFile', () => {
  it('knows archives, pictures and compiled files kept next to the configuration', () => {
    for (const path of [
      'backups/mittens.zip',
      'old.tar.gz',
      'cat.PNG',
      'photos/tabby.jpeg',
      'klippy/extras/purr.pyc',
      'firmware/laser-mouse.bin',
    ]) {
      expect(isBinaryConfigFile(path), path).toBe(true);
    }
  });

  it('treats everything else as text', () => {
    for (const path of ['printer.cfg', 'moonraker.conf', 'macros/purr.cfg', 'notes.txt', 'zip']) {
      expect(isBinaryConfigFile(path), path).toBe(false);
    }
  });
});
