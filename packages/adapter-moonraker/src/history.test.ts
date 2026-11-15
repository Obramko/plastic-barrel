import { describe, expect, it } from 'vitest';
import { historyJobFrom, readHistorySince } from './history.ts';
import { RpcError } from './rpc.ts';

const job = (extra: Record<string, unknown> = {}) => ({
  job_id: '000001',
  filename: 'Wand handle.gcode',
  status: 'completed',
  start_time: 1_000.5,
  end_time: 1_600.25,
  print_duration: 540.4,
  filament_used: 1234.56,
  ...extra,
});

describe('historyJobFrom', () => {
  it('reads the fields, with fractions of a second', () => {
    expect(historyJobFrom(job())).toEqual({
      jobId: '000001',
      filename: 'Wand handle.gcode',
      status: 'completed',
      startedAt: new Date(1_000_500),
      endedAt: new Date(1_600_250),
      printDurationS: 540,
      filamentMm: 1234.56,
      spoolIds: null,
    });
  });

  it('reads the Spoolman spools set during the job, as text', () => {
    const spools = (value: unknown, extra: Record<string, unknown> = {}) =>
      job({
        auxiliary_data: [
          { provider: 'sensor', name: 'chamber', value: 31 },
          { provider: 'spoolman', name: 'spool_ids', value, ...extra },
        ],
      });
    expect(historyJobFrom(spools([41, 7]))?.spoolIds).toEqual(['41', '7']);
    expect(historyJobFrom(spools([]))?.spoolIds).toEqual([]);
    // Spoolman sets no spool as null in the list; a value that is no list says nothing.
    expect(historyJobFrom(spools([41, null, 'x', 1.5]))?.spoolIds).toEqual(['41']);
    expect(historyJobFrom(spools('41'))?.spoolIds).toBeNull();
    expect(historyJobFrom(job({ auxiliary_data: [] }))?.spoolIds).toBeNull();
    expect(historyJobFrom(job({ auxiliary_data: 'none' }))?.spoolIds).toBeNull();
  });

  it('leaves the filament empty when the entry has none', () => {
    expect(historyJobFrom(job({ filament_used: undefined }))?.filamentMm).toBeNull();
    expect(historyJobFrom(job({ filament_used: 'lots' }))?.filamentMm).toBeNull();
    expect(historyJobFrom(job({ filament_used: -1 }))?.filamentMm).toBeNull();
  });

  it('leaves the print time empty when the entry has none', () => {
    expect(historyJobFrom(job({ print_duration: undefined }))?.printDurationS).toBeNull();
    expect(historyJobFrom(job({ print_duration: 'long' }))?.printDurationS).toBeNull();
    expect(historyJobFrom(job({ print_duration: -3 }))?.printDurationS).toBeNull();
  });

  it('reads a status it does not know as unknown', () => {
    expect(historyJobFrom(job({ status: 'chewed_by_cat' }))?.status).toBe('unknown');
    expect(historyJobFrom(job({ status: undefined }))?.status).toBe('unknown');
  });

  it('leaves the end empty while the job runs', () => {
    expect(historyJobFrom(job({ status: 'in_progress', end_time: null }))?.endedAt).toBeNull();
    expect(historyJobFrom(job({ end_time: undefined }))?.endedAt).toBeNull();
  });

  it('drops an entry without an id, a filename or a start', () => {
    expect(historyJobFrom(job({ job_id: undefined }))).toBeNull();
    expect(historyJobFrom(job({ filename: 7 }))).toBeNull();
    expect(historyJobFrom(job({ start_time: null }))).toBeNull();
    expect(historyJobFrom(job({ start_time: 'soon' }))).toBeNull();
    expect(historyJobFrom('Mittens')).toBeNull();
  });
});

describe('readHistorySince', () => {
  it('answers null when the method is unknown, even if the component was listed', async () => {
    const call = async () => {
      throw new RpcError(-32601, 'Method not found');
    };
    expect(await readHistorySince(call, new Date(0))).toBeNull();
  });

  it('rejects on any other failure, so a slow printer is not one without history', async () => {
    const call = async () => {
      throw new RpcError(-1, 'Timed out');
    };
    await expect(readHistorySince(call, new Date(0))).rejects.toThrow('Timed out');
  });

  it('rejects a page whose jobs are not a list', async () => {
    await expect(readHistorySince(async () => ({ jobs: 'many' }), new Date(0))).rejects.toThrow(
      /jobs/,
    );
    await expect(readHistorySince(async () => null, new Date(0))).rejects.toThrow(/jobs/);
  });

  it('reads a long history page by page, up to 2000 pages', async () => {
    let asked = 0;
    const call = async (params: Record<string, unknown>) => {
      asked++;
      const start = Number(params.start);
      return { jobs: Array.from({ length: 50 }, (_, i) => job({ job_id: String(start + i) })) };
    };
    await expect(readHistorySince(call, new Date(0))).rejects.toThrow(/2000 pages/);
    expect(asked).toBe(2000);
  });

  it('rejects a printer that answers the same page again, as one that ignores where to start', async () => {
    let asked = 0;
    const full = Array.from({ length: 50 }, (_, i) => job({ job_id: String(i) }));
    const call = async () => {
      asked++;
      return { jobs: full };
    };
    await expect(readHistorySince(call, new Date(0))).rejects.toThrow(/again/);
    expect(asked).toBe(2);
  });

  it('sends the time in seconds, oldest first, and keeps the readable entries', async () => {
    const seen: unknown[] = [];
    const call = async (params: Record<string, unknown>) => {
      seen.push(params);
      return { jobs: [job(), job({ job_id: undefined }), job({ job_id: '000002' })] };
    };
    const jobs = await readHistorySince(call, new Date(2_000_500));
    expect(seen).toEqual([{ since: 2_000.5, order: 'asc', start: 0, limit: 50 }]);
    expect(jobs?.map((j) => j.jobId)).toEqual(['000001', '000002']);
  });
});
