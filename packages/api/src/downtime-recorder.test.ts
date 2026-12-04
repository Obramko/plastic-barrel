import {
  createFarmHooks,
  emptySnapshot,
  FakeClock,
  type PrinterView,
  type TechnicalState,
} from '@plastic-barrel/core';
import type { DowntimeKind, OpenDowntime } from '@plastic-barrel/db';
import { describe, expect, it } from 'vitest';
import { DowntimeRecorder } from './downtime-recorder.ts';

const start = new Date('2026-12-01T08:00:00Z');
const MIN = 60_000;

function view(
  name: string,
  state: TechnicalState,
  extra: { mode?: PrinterView['mode']; connection?: 'online' | 'connecting' | 'unreachable' } = {},
): PrinterView {
  return {
    id: name,
    name,
    mode: extra.mode ?? 'auto',
    state,
    snapshot: emptySnapshot(extra.connection ?? (state === 'offline' ? 'unreachable' : 'online')),
  } as PrinterView;
}

/** Spans in memory, as the repository keeps them, with every call written down. */
class FakeDowntime {
  readonly spans: Array<{ printerId: string; kind: DowntimeKind; from: Date; to: Date | null }> =
    [];

  constructor(open: OpenDowntime[] = []) {
    for (const span of open) {
      this.spans.push({ printerId: span.printerId, kind: span.kind, from: span.started, to: null });
    }
  }

  async open(): Promise<OpenDowntime[]> {
    return this.spans
      .filter((span) => span.to === null)
      .map((span) => ({ printerId: span.printerId, kind: span.kind, started: span.from }));
  }

  async begin(printerId: string, kind: DowntimeKind, at: Date): Promise<void> {
    if (this.spans.some((s) => s.printerId === printerId && s.kind === kind && s.to === null)) {
      return;
    }
    this.spans.push({ printerId, kind, from: at, to: null });
  }

  async end(printerId: string, kind: DowntimeKind, at: Date): Promise<void> {
    for (const span of this.spans) {
      if (span.printerId === printerId && span.kind === kind && span.to === null) span.to = at;
    }
  }
}

function setup(views: PrinterView[], open: OpenDowntime[] = []) {
  const clock = new FakeClock(start);
  const hooks = createFarmHooks();
  const downtime = new FakeDowntime(open);
  const errors: unknown[] = [];
  const recorder = new DowntimeRecorder({
    farm: { views: () => views },
    hooks,
    printerDowntime: downtime,
    clock,
    onHookError: (error) => errors.push(error),
  });
  const update = async (next: PrinterView) => {
    await hooks.printerUpdated.promise(next);
    await recorder.whenIdle();
  };
  return { clock, hooks, downtime, recorder, update, errors };
}

const spans = (downtime: FakeDowntime) =>
  downtime.spans.map((s) => [
    s.printerId,
    s.kind,
    s.from.toISOString(),
    s.to?.toISOString() ?? null,
  ]);

describe('DowntimeRecorder', () => {
  it('opens a span when a printer cannot print and closes it when it can again', async () => {
    const { clock, downtime, recorder, update, errors } = setup([view('Tiger', 'idle')]);
    await recorder.start();

    clock.advance(10 * MIN);
    await update(view('Tiger', 'offline'));
    clock.advance(5 * MIN);
    // Still away: nothing new.
    await update(view('Tiger', 'offline'));
    clock.advance(25 * MIN);
    await update(view('Tiger', 'error'));
    clock.advance(20 * MIN);
    await update(view('Tiger', 'error', { mode: 'out_of_service' }));
    clock.advance(60 * MIN);
    await update(view('Tiger', 'idle'));

    expect(spans(downtime)).toEqual([
      ['Tiger', 'offline', '2026-12-01T08:10:00.000Z', '2026-12-01T08:40:00.000Z'],
      ['Tiger', 'error', '2026-12-01T08:40:00.000Z', '2026-12-01T10:00:00.000Z'],
      ['Tiger', 'out_of_service', '2026-12-01T09:00:00.000Z', '2026-12-01T10:00:00.000Z'],
    ]);
    expect(errors).toEqual([]);
  });

  it('keeps the spans open before a restart until the printer is seen again, and leaves connecting alone', async () => {
    const { clock, downtime, recorder, update } = setup(
      [view('Luna', 'offline', { connection: 'connecting', mode: 'out_of_service' })],
      [{ printerId: 'Luna', kind: 'offline', started: new Date('2026-12-01T07:00:00Z') }],
    );
    await recorder.start();
    // Still connecting after the restart: the offline span stays open, out of service opens.
    expect(spans(downtime)).toEqual([
      ['Luna', 'offline', '2026-12-01T07:00:00.000Z', null],
      ['Luna', 'out_of_service', '2026-12-01T08:00:00.000Z', null],
    ]);

    clock.advance(3 * MIN);
    await update(view('Luna', 'idle', { mode: 'manual' }));
    expect(spans(downtime)).toEqual([
      ['Luna', 'offline', '2026-12-01T07:00:00.000Z', '2026-12-01T08:03:00.000Z'],
      ['Luna', 'out_of_service', '2026-12-01T08:00:00.000Z', '2026-12-01T08:03:00.000Z'],
    ]);
  });

  it('closes the spans of a printer that leaves the farm', async () => {
    const { clock, downtime, recorder, hooks } = setup([view('Mittens', 'offline')]);
    await recorder.start();
    clock.advance(MIN);
    await hooks.printerRemoved.promise({ id: 'Mittens' } as never);
    await recorder.whenIdle();
    expect(spans(downtime)).toEqual([
      ['Mittens', 'offline', '2026-12-01T08:00:00.000Z', '2026-12-01T08:01:00.000Z'],
    ]);
  });
});
