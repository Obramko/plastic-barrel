import {
  createFarmHooks,
  type FarmAction,
  type PrinterView,
  type SpoolmanStockSpool,
  type SpoolReplaced,
  type SpoolStretch,
  spoolLabelFactsOf,
} from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { RunoutReplacements } from './runout-replacement.ts';

const PAUSED = new Date('2026-11-14T20:00:00Z');

type Spool = NonNullable<PrinterView['spool']>;

const spoolmanSpool = (patch: Partial<Spool> = {}): Spool => ({
  id: '57',
  filamentId: '7',
  material: 'PLA',
  colour: 'FF88AA',
  remainingG: 0,
  initialG: 1000,
  source: 'spoolman',
  ...spoolLabelFactsOf({}),
  spoolmanG: null,
  correction: null,
  ...patch,
});

function setup(options: {
  spool: Spool | null;
  stock?: SpoolmanStockSpool[];
  stretches?: Partial<SpoolStretch>[];
  actions?: Partial<FarmAction>[];
  replaced?: SpoolReplaced;
  untracked?: PrinterView['untracked'];
  tools?: PrinterView['tools'];
  activeTool?: number;
}) {
  const hooks = createFarmHooks();
  const calls: string[] = [];
  let view = {
    id: 'whiskers',
    name: 'Whiskers',
    location: { id: 'den', name: 'Den' },
    spool: options.spool,
    untracked: options.untracked ?? null,
    spoolQuestion: null,
    tools: options.tools ?? [],
    snapshot: { activeTool: options.activeTool ?? null },
  } as unknown as PrinterView;
  const farm = {
    view: (id: string) => (id === 'whiskers' ? view : null),
    replaceSpool: async (
      id: string,
      fullG: number,
      actor: { userId: string | null; via: string },
    ) => {
      calls.push(`replace ${id} ${fullG} ${actor.userId} ${actor.via}`);
      return options.replaced ?? ({ ok: true, view } as SpoolReplaced);
    },
    askSpoolReplaced: async (
      id: string,
      spoolId: string | null,
      options: { untracked?: boolean; tool?: number | null } = {},
    ) => {
      const on = options.tool == null ? '' : ` T${options.tool}`;
      calls.push(`ask ${id} ${spoolId}${options.untracked === true ? ' untracked' : ''}${on}`);
      return true;
    },
    settleSpoolQuestion: async (id: string, reason: string) => {
      calls.push(`settle ${id} ${reason}`);
      return true;
    },
  };
  const service = new RunoutReplacements({
    farm,
    hooks,
    spoolHistory: {
      list: async (filter) => {
        calls.push(`history ${filter.printerId} ${filter.from?.toISOString()}`);
        return (options.stretches ?? []) as SpoolStretch[];
      },
    },
    farmActions: {
      since: async (locationId, from) => {
        calls.push(`actions ${locationId} ${from.toISOString()}`);
        return (options.actions ?? []) as FarmAction[];
      },
    },
    curves: { runoutChecks: async () => [] },
    spoolman: { spools: async () => options.stock ?? null },
    fullSpoolG: async () => 1000,
    onHookError: (error) => {
      throw error;
    },
  });
  service.start();
  const resume = async () => {
    await hooks.runoutResumed.promise({ printerId: 'whiskers', pausedSince: PAUSED });
    await service.whenIdle();
  };
  const decisions = () => calls.filter((call) => !/^(history|actions) /.test(call));
  return {
    hooks,
    calls,
    decisions,
    resume,
    service,
    setView: (patch: Partial<PrinterView>) => {
      view = { ...view, ...patch };
    },
    view: () => view,
  };
}

const stock = (remainingG: number | null, usedG: number): SpoolmanStockSpool => ({
  id: '57',
  filamentId: '7',
  remainingG,
  usedG,
  registeredAt: null,
});

describe('RunoutReplacements', () => {
  it('records "spool replaced" as the printer when the spool that ran out has 0 g left', async () => {
    const farm = setup({ spool: spoolmanSpool({ remainingG: 120 }), stock: [stock(0, 1000)] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['replace whiskers 1000 null printer']);
  });

  it('records it too when what is left is within the spool’s measurement error', async () => {
    // 5 % of a 1000 g spool without runout history: 50 g.
    const farm = setup({ spool: spoolmanSpool(), stock: [stock(50, 950)] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['replace whiskers 1000 null printer']);
  });

  it('asks when more is left than the error', async () => {
    const farm = setup({ spool: spoolmanSpool(), stock: [stock(51, 949)] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['ask whiskers 57']);
  });

  it('judges by the corrected weight, and by what the spool held when new', async () => {
    // Spoolman still counts 98 g; a spool of 1000 g is as good as empty within 50 g.
    const listed = { ...stock(20, 902), spoolmanG: 98, wholeG: 1000 };
    const farm = setup({ spool: spoolmanSpool(), stock: [listed] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['replace whiskers 1000 null printer']);
    const uncorrected = setup({ spool: spoolmanSpool(), stock: [stock(98, 902)] });
    await uncorrected.resume();
    expect(uncorrected.decisions()).toEqual(['ask whiskers 57']);
  });

  it('asks when nobody knows the weight left', async () => {
    const farm = setup({ spool: spoolmanSpool({ remainingG: null }), stock: [] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['ask whiskers 57']);
  });

  it('reads the printer’s own reading when the farm’s Spoolman does not list the spool', async () => {
    const farm = setup({ spool: spoolmanSpool({ remainingG: 8, initialG: 1000 }), stock: [] });
    await farm.resume();
    expect(farm.decisions()).toEqual(['replace whiskers 1000 null printer']);
  });

  it('asks when the replacement is refused, since a person can pick any spool', async () => {
    const farm = setup({
      spool: spoolmanSpool(),
      stock: [stock(0, 1000)],
      replaced: { ok: false, reason: 'no_unused_spool' },
    });
    await farm.resume();
    expect(farm.decisions()).toEqual(['replace whiskers 1000 null printer', 'ask whiskers 57']);
  });

  it('judges a filament entered by hand by its weight entered, against the full spool weight', async () => {
    const manual = spoolmanSpool({ id: null, filamentId: null, source: 'manual' });
    const empty = setup({ spool: { ...manual, remainingG: 30, initialG: null } });
    await empty.resume();
    expect(empty.decisions()).toEqual(['replace whiskers 1000 null printer']);
    const full = setup({ spool: { ...manual, remainingG: 400, initialG: null } });
    await full.resume();
    expect(full.decisions()).toEqual(['ask whiskers null']);
  });

  it('does nothing when a spool change was heard of during the pause', async () => {
    const stretch = setup({
      spool: spoolmanSpool(),
      stock: [stock(500, 500)],
      stretches: [{ printerId: 'whiskers', loadedAt: new Date('2026-11-14T20:05:00Z') }],
    });
    await stretch.resume();
    expect(stretch.calls).toContain(`history whiskers ${PAUSED.toISOString()}`);
    expect(stretch.decisions()).toEqual([]);
    const action = setup({
      spool: spoolmanSpool({ id: null, source: 'manual', remainingG: 1000 }),
      actions: [
        { kind: 'plate_cleared', printerId: 'whiskers' },
        { kind: 'spool_replaced', printerId: 'whiskers' },
      ],
    });
    await action.resume();
    expect(action.calls).toContain(`actions den ${PAUSED.toISOString()}`);
    expect(action.decisions()).toEqual([]);
  });

  it('is not misled by a spool loaded before the pause or a replacement on another printer', async () => {
    const farm = setup({
      spool: spoolmanSpool(),
      stock: [stock(500, 500)],
      stretches: [{ printerId: 'whiskers', loadedAt: new Date('2026-11-14T08:00:00Z') }],
      actions: [{ kind: 'spool_replaced', printerId: 'mittens' }],
    });
    await farm.resume();
    expect(farm.decisions()).toEqual(['ask whiskers 57']);
  });

  it('does nothing for a printer without a known filament', async () => {
    const farm = setup({ spool: null });
    await farm.resume();
    expect(farm.decisions()).toEqual([]);
  });

  it('closes the question when the spool is replaced', async () => {
    const farm = setup({ spool: spoolmanSpool() });
    await farm.hooks.spoolReplaced.promise({ printerId: 'whiskers' });
    await farm.service.whenIdle();
    expect(farm.decisions()).toEqual(['settle whiskers spool_replaced']);
  });

  it('closes the question when the printer reports another spool than the one asked about', async () => {
    const farm = setup({ spool: spoolmanSpool() });
    const since = new Date('2026-11-14T20:10:00Z');
    farm.setView({ spoolQuestion: { since, spoolId: '57' } });
    await farm.hooks.printerUpdated.promise(farm.view());
    farm.setView({ spool: null });
    await farm.hooks.printerUpdated.promise(farm.view());
    await farm.service.whenIdle();
    expect(farm.decisions()).toEqual([]);
    farm.setView({ spool: spoolmanSpool({ id: '58' }) });
    await farm.hooks.printerUpdated.promise(farm.view());
    await farm.service.whenIdle();
    expect(farm.decisions()).toEqual(['settle whiskers spool_replaced']);
  });

  describe('a printer without tracking (untracked filament design 8.5)', () => {
    const list = (changedAt: Date) => ({
      since: new Date('2026-11-14T10:00:00Z'),
      changedAt,
      entries: [{ filamentProfileId: 'pla', namedColourIds: [] }],
    });

    it('asks whether the same filament is loaded', async () => {
      const farm = setup({ spool: null, untracked: list(new Date('2026-11-14T10:00:00Z')) });
      await farm.resume();
      expect(farm.decisions()).toEqual(['ask whiskers null untracked']);
    });

    it('does not ask when the list changed since the pause began', async () => {
      const farm = setup({ spool: null, untracked: list(new Date('2026-11-14T20:05:00Z')) });
      await farm.resume();
      expect(farm.decisions()).toEqual([]);
    });

    it('does not ask when a spool came since the pause began', async () => {
      const farm = setup({
        spool: null,
        untracked: list(new Date('2026-11-14T10:00:00Z')),
        stretches: [{ loadedAt: new Date('2026-11-14T20:03:00Z') }],
      });
      await farm.resume();
      expect(farm.decisions()).toEqual([]);
    });

    it('tracking that comes back answers it', async () => {
      const farm = setup({ spool: null, untracked: list(new Date('2026-11-14T10:00:00Z')) });
      farm.setView({
        untracked: null,
        spool: spoolmanSpool(),
        spoolQuestion: { since: PAUSED, spoolId: null, untracked: true },
      });
      await farm.hooks.printerUpdated.promise(farm.view());
      await farm.service.whenIdle();
      expect(farm.decisions()).toEqual(['settle whiskers spool_replaced']);
    });
  });
});

describe('a runout on a printer that keeps a spool per tool (untracked filament per head design 6.4)', () => {
  const since = new Date('2026-11-14T08:00:00Z');
  const untracked = { since, changedAt: since, entries: [] };
  const held = (tool: number, change: object = {}) => ({
    tool,
    spool: null,
    untracked: null,
    untrackedLast: null,
    empty: null,
    ...change,
  });
  const tools = [held(0, { spool: spoolmanSpool() }), held(1, { untracked })];

  it('asks about the filament of the tool that printed, when it is without tracking', async () => {
    const farm = setup({ spool: null, tools, activeTool: 1 });
    await farm.resume();
    expect(farm.decisions()).toEqual(['ask whiskers null untracked T1']);
  });

  it('asks about the spool of the tool that printed, whatever the other tool holds', async () => {
    const spool = spoolmanSpool();
    const farm = setup({ spool, stock: [stock(500, 500)], tools, activeTool: 0 });
    await farm.resume();
    expect(farm.decisions()).toEqual(['ask whiskers 57 T0']);
  });

  it('a change on the other tool during the pause answers nothing', async () => {
    const loadedAt = new Date('2026-11-14T20:05:00Z');
    const other = setup({
      spool: null,
      tools,
      activeTool: 1,
      stretches: [{ printerId: 'whiskers', tool: 0, loadedAt }],
    });
    await other.resume();
    expect(other.decisions()).toEqual(['ask whiskers null untracked T1']);
    const same = setup({
      spool: null,
      tools,
      activeTool: 1,
      stretches: [{ printerId: 'whiskers', tool: 1, loadedAt }],
    });
    await same.resume();
    expect(same.decisions()).toEqual([]);
  });

  it('a spool on the tool asked about answers the question, one on the other tool does not', async () => {
    const farm = setup({ spool: null, tools, activeTool: 1 });
    farm.setView({
      spoolQuestion: { since, spoolId: null, untracked: true, tool: 1 },
      tools: [held(0, { spool: spoolmanSpool({ id: '61' }) }), held(1, { untracked })],
    } as Partial<PrinterView>);
    await farm.hooks.printerUpdated.promise(farm.view());
    await farm.service.whenIdle();
    expect(farm.decisions()).toEqual([]);
    farm.setView({ tools: [held(0), held(1, { spool: spoolmanSpool({ id: '61' }) })] });
    await farm.hooks.printerUpdated.promise(farm.view());
    await farm.service.whenIdle();
    expect(farm.decisions()).toEqual(['settle whiskers spool_replaced']);
  });
});
