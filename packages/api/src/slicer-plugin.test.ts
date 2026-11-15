import { describe, expect, it } from 'vitest';
import { loadSlicerPlugin, pluginVersion } from './slicer-plugin.ts';

describe('the OrcaSlicer plugin header', () => {
  it('reads the version of the [tool.orcaslicer.plugin] table, as OrcaSlicer does', () => {
    const source = [
      '# /// script',
      '# requires-python = ">=3.12"',
      '#',
      '# [tool.other]',
      '# version = "9.9.9"',
      '#',
      '# [tool.orcaslicer.plugin]',
      '# name = "Laser mouse"',
      '# version = "1.2.3"',
      '# ///',
      'import orca',
    ].join('\n');
    expect(pluginVersion(source)).toBe('1.2.3');
  });

  it('answers null without a header or a version', () => {
    expect(pluginVersion('import orca\n')).toBeNull();
    expect(
      pluginVersion('# /// script\n# [tool.orcaslicer.plugin]\n# name = "x"\n# ///\n'),
    ).toBeNull();
  });

  it('reads the plugin the server serves', () => {
    const plugin = loadSlicerPlugin();
    expect(plugin?.fileName).toBe('plastic_barrel_orca.py');
    expect(plugin?.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('answers null for a missing file', () => {
    expect(loadSlicerPlugin('/nonexistent/plastic_barrel_orca.py')).toBeNull();
  });
});
