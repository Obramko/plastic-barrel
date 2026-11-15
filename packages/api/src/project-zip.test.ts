import { describe, expect, it } from 'vitest';
import { bufferSource, ProjectZipError, readProjectEntries } from './project-zip.ts';
import { buildProject, buildZip } from './test-project.ts';

/** A source that counts the bytes read, to see the meshes are never read. */
function counted(bytes: Buffer) {
  const source = bufferSource(bytes);
  const reads: Array<[number, number]> = [];
  return {
    reads,
    source: {
      size: source.size,
      read: (start: number, end: number) => {
        reads.push([start, end]);
        return source.read(start, end);
      },
      stream: (start: number, end: number) => {
        reads.push([start, end]);
        return source.stream(start, end);
      },
    },
  };
}

async function refusal(bytes: Buffer, limits?: Parameters<typeof readProjectEntries>[1]) {
  try {
    await readProjectEntries(bufferSource(bytes), limits);
  } catch (error) {
    if (error instanceof ProjectZipError) return error.code;
    throw error;
  }
  return null;
}

describe('readProjectEntries', () => {
  it('reads the four entries of a project and nothing else', async () => {
    const bytes = buildProject();
    const { source, reads } = counted(bytes);
    const entries = await readProjectEntries(source);
    expect(entries.model).toContain('<build>');
    expect(entries.modelSettings).toContain('Feather clip');
    expect(JSON.parse(entries.projectSettings ?? '{}')).toMatchObject({ layer_height: '0.2' });
    expect(entries.layerRanges).toBeNull();
    expect(entries.prusaConfig).toBe(false);
    const read = reads.reduce((sum, [start, end]) => sum + end - start, 0);
    // Each mesh is 8 KiB that do not compress; none of them is read.
    expect(read).toBeLessThan(bytes.length - 2 * 8192);
  });

  it('reads stored and deflated entries and ZIP64 records', async () => {
    const zip = buildZip(
      [
        { name: '3D/3dmodel.model', data: '<model/>', method: 'store' },
        { name: 'Metadata/Slic3r_PE.config', data: '; cat' },
      ],
      { zip64: true },
    );
    const entries = await readProjectEntries(bufferSource(zip));
    expect(entries.model).toContain('<model/>');
    expect(entries.prusaConfig).toBe(true);
  });

  it('refuses what is no zip or has no model', async () => {
    expect(await refusal(Buffer.from('; a gcode file\nG28\n'))).toBe('not_3mf');
    expect(await refusal(buildZip([{ name: 'laser mouse.txt', data: 'meow' }]))).toBe('not_3mf');
  });

  it('refuses too many entries and an entry over the limit', async () => {
    const many = buildZip(
      Array.from({ length: 6 }, (_, i) => ({ name: `3D/${i}.model`, data: 'x' })).concat({
        name: '3D/3dmodel.model',
        data: '<model/>',
      }),
    );
    expect(await refusal(many, { maxEntries: 5 })).toBe('too_many_entries');
    const large = buildZip([
      { name: '3D/3dmodel.model', data: '<model/>' },
      { name: 'Metadata/model_settings.config', data: 'x'.repeat(5000) },
    ]);
    expect(await refusal(large, { maxEntryBytes: 1000 })).toBe('entry_too_large');
    const huge = buildZip([{ name: '3D/3dmodel.model', data: 'x'.repeat(5000) }]);
    expect(await refusal(huge, { maxModelBytes: 1000 })).toBe('entry_too_large');
  });

  it('scans a model with its meshes inline for its start and its build', async () => {
    const vertices = '<vertex x="1" y="2" z="3"/>'.repeat(6000);
    const model = `<model><metadata name="Application">BambuStudio-2.4.1</metadata><resources><object id="1"><mesh>${vertices}</mesh></object></resources><build><item objectid="1"/></build></model>`;
    const entries = await readProjectEntries(
      bufferSource(buildZip([{ name: '3D/3dmodel.model', data: model }])),
      { maxEntryBytes: 1000 },
    );
    expect(entries.model).toContain('BambuStudio-2.4.1');
    expect(entries.model).toContain('<build><item objectid="1"/></build>');
    expect(entries.model?.length).toBeLessThan(model.length / 2);
  });

  it('refuses an entry whose bytes do not match its checksum', async () => {
    const zip = buildZip([
      { name: '3D/3dmodel.model', data: '<model>cat</model>', method: 'store' },
    ]);
    const at = zip.indexOf('cat');
    zip.write('dog', at);
    expect(await refusal(zip)).toBe('not_3mf');
  });
});
