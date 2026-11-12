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
    });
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

  it('stops after 200 pages when the printer never ends a list', async () => {
    let asked = 0;
    const full = Array.from({ length: 50 }, (_, i) => job({ job_id: String(i) }));
    const call = async () => {
      asked++;
      return { jobs: full };
    };
    await expect(readHistorySince(call, new Date(0))).rejects.toThrow(/200 pages/);
    expect(asked).toBe(200);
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
