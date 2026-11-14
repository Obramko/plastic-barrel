import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixture, type PrintFarm, printFarm, until } from './print-test-support.ts';
import { PrinterDistributions } from './printer-distributions.ts';

const WAND = fixture('orca-wand-handles-one-slot.gcode');
/** Larger than the buffers on the way, so that a held upload is still on its way. */
const LARGE = Buffer.alloc(32 * 1024 * 1024, 'G1 X1\n');

let farm: PrintFarm;
let admin: string;
let viewer: string;

function send(method: 'GET' | 'POST', url: string, session: string, payload?: unknown) {
  return farm.t.app.inject({
    method,
    url,
    cookies: { pb_session: session },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

interface Target {
  printerId: string;
  state: string;
  waitingFor: string | null;
  problem: string | null;
}

async function overview(plateId: string) {
  return (await send('GET', `/api/plates/${plateId}/printers-with-files`, admin)).json();
}

async function targetOf(plateId: string, printerId: string): Promise<Target | undefined> {
  const { distribution } = await overview(plateId);
  return distribution?.targets.find((target: Target) => target.printerId === printerId);
}

async function distribute(plateId: string, printerIds: string[]) {
  const response = await send('POST', `/api/plates/${plateId}/distribute`, admin, { printerIds });
  expect(response.statusCode).toBe(201);
  return response.json() as { id: string };
}

/** Moves the clock past a retry until `check` holds; the timer is set just after the state is. */
async function afterRetry(what: string, check: () => boolean | Promise<boolean>) {
  await until(what, async () => {
    await farm.t.lightSchedule.advance(60_000);
    return check();
  });
}

function holds(sim: PrintSim, name: string): boolean {
  return sim.files.get(`${name}.gcode`) !== null;
}

/** Puts the printer into a print and waits until the farm has seen it. */
async function printing(id: string, sim: PrintSim) {
  sim.files.put('cat-toy.gcode', new Uint8Array(WAND));
  sim.startPrint('cat-toy.gcode');
  await until('the print', () => farm.t.farm.view(id)?.snapshot.job?.state === 'printing');
}

type Printer = Awaited<ReturnType<PrintFarm['addPrinter']>>;
type PrintSim = Printer['sim'];

beforeAll(async () => {
  farm = await printFarm();
  await farm.t.createUser('whiskers', 'purr-purr', ['admin']);
  await farm.t.createUser('oreo', 'meow-meow-meow', ['viewer']);
  admin = await farm.t.login('whiskers', 'purr-purr');
  viewer = await farm.t.login('oreo', 'meow-meow-meow');
});

afterAll(async () => {
  await farm?.close();
});

// The large files take their time on a machine that runs every test at once.
describe('distributing a plate', { timeout: 30_000 }, () => {
  it('distributing puts the newest version on idle printers of the profile', async () => {
    const plate = await farm.plateOf('Wand handles', WAND);
    const luna = await farm.addPrinter('Luna idle');
    const ginger = await farm.addPrinter('Ginger idle');

    await distribute(plate.id, [luna.id, ginger.id]);

    await until(
      'both files',
      () => holds(luna.sim, 'Wand handles') && holds(ginger.sim, 'Wand handles'),
    );
    await until('nothing left to do', async () => (await overview(plate.id)).distribution === null);
    const seen = await overview(plate.id);
    const row = seen.printers.find((printer: { id: string }) => printer.id === luna.id);
    expect(row.holds).toEqual([
      {
        versionId: plate.versionId,
        number: 1,
        path: 'Wand handles.gcode',
        adopted: false,
        since: expect.any(String),
      },
    ]);
    expect(seen.newest).toMatchObject({ versionId: plate.versionId, number: 1 });
  });

  it('a file that changed on the printer does not count as the version', async () => {
    const plate = await farm.plateOf('Changed wand', WAND);
    const luna = await farm.addPrinter('Luna changed');
    await distribute(plate.id, [luna.id]);
    await until('the file', () => holds(luna.sim, 'Changed wand'));
    await until('recorded', async () => (await overview(plate.id)).distribution === null);

    luna.sim.files.put('Changed wand.gcode', new Uint8Array(Buffer.from('G1 X2\n')), 12345);

    const row = (await overview(plate.id)).printers.find(
      (printer: { id: string }) => printer.id === luna.id,
    );
    expect(row.holds).toEqual([]);
  });

  it('a printing printer gets it after its print', async () => {
    const plate = await farm.plateOf('After print', WAND);
    const tiger = await farm.addPrinter('Tiger printing');
    await printing(tiger.id, tiger.sim);

    await distribute(plate.id, [tiger.id]);

    await until('the wait', async () => (await targetOf(plate.id, tiger.id))?.state === 'waiting');
    expect((await targetOf(plate.id, tiger.id))?.waitingFor).toBe('print_end');
    expect(holds(tiger.sim, 'After print')).toBe(false);

    tiger.sim.finishPrint('complete');
    await until('the file', () => holds(tiger.sim, 'After print'));
  });

  it('an offline printer gets it when it is back', async () => {
    const plate = await farm.plateOf('Back online', WAND);
    const whiskers = await farm.addPrinter('Whiskers away');
    await whiskers.sim.stop();
    await until('offline', () => farm.t.farm.view(whiskers.id)?.snapshot.connection !== 'online');

    await distribute(plate.id, [whiskers.id]);
    await until(
      'the wait',
      async () => (await targetOf(plate.id, whiskers.id))?.state === 'waiting',
    );
    expect((await targetOf(plate.id, whiskers.id))?.waitingFor).toBe('online');

    const back = await farm.addPrinter('Spare sim');
    await farm.t.printers.update(whiskers.id, { baseUrl: back.sim.url });
    await farm.t.farm.reload(whiskers.id);
    await until('the file', () => holds(back.sim, 'Back online'));
  });

  it('a target cut by a restart goes out again', async () => {
    const plate = await farm.plateOf('After restart', WAND);
    const luna = await farm.addPrinter('Luna restart');
    const { t } = farm;
    const id = await t.distributions.add(
      {
        plateId: plate.id,
        versionId: plate.versionId,
        startedBy: null,
        printerIds: [luna.id],
      },
      t.clock.now(),
    );
    await t.distributions.move(id, luna.id, 'waiting', { state: 'sending' }, t.clock.now());

    const { files } = farm.services();
    const restarted = new PrinterDistributions({
      ...t,
      printerFiles: files,
      schedule: t.lightSchedule,
      writesAllowed: async () => true,
      onHookError: (error) => {
        throw error;
      },
    });
    await restarted.start();

    await until('the file', () => holds(luna.sim, 'After restart'));
    await restarted.stop();
  });

  it('a newer version drops the waits for the older one', async () => {
    const plate = await farm.plateOf('Two versions', WAND);
    const tiger = await farm.addPrinter('Tiger newer');
    await printing(tiger.id, tiger.sim);
    const { id } = await distribute(plate.id, [tiger.id]);

    await farm.versionAdded(plate.id);

    await until(
      'the drop',
      async () => (await farm.t.distributions.get(id))?.targets[0]?.state === 'dropped',
    );
  });

  it('a newer version stops a file of the older one on its way', async () => {
    const plate = await farm.plateOf('Stopped by newer', LARGE);
    const socks = await farm.addPrinter('Socks newer');
    const release = socks.sim.files.holdUploads();
    const { id } = await distribute(plate.id, [socks.id]);
    await until('sending', async () => (await targetOf(plate.id, socks.id))?.state === 'sending');

    await farm.versionAdded(plate.id);
    release();

    await until(
      'the drop',
      async () => (await farm.t.distributions.get(id))?.targets[0]?.state === 'dropped',
    );
    expect(holds(socks.sim, 'Stopped by newer')).toBe(false);
  });

  it('sending again reaches a folder that lost its file while others still wait', async () => {
    const plate = await farm.plateOf('Sent again', WAND);
    const luna = await farm.addPrinter('Luna again');
    const tiger = await farm.addPrinter('Tiger again');
    await printing(tiger.id, tiger.sim);
    await distribute(plate.id, [luna.id, tiger.id]);
    await until('the file', () => holds(luna.sim, 'Sent again'));
    await until('done', async () => (await targetOf(plate.id, luna.id))?.state === 'done');

    luna.sim.files.delete('Sent again.gcode');
    await distribute(plate.id, [luna.id]);

    await until('the file again', () => holds(luna.sim, 'Sent again'));
    tiger.sim.finishPrint('complete');
  });

  it('an archived printer leaves nothing waiting', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Archived wand', WAND);
    const tiger = await farm.addPrinter('Tiger archived');
    await printing(tiger.id, tiger.sim);
    const { id } = await distribute(plate.id, [tiger.id]);

    tiger.sim.finishPrint('complete');
    await t.printers.archive(tiger.id, { at: t.clock.now() });
    await t.farm.reload(tiger.id);
    await t.distributionService.distribute({ plateId: plate.id, printerIds: [], by: null });

    await until(
      'the target',
      async () => (await t.distributions.get(id))?.targets[0]?.state === 'cancelled',
    );
  });

  it('auto distribute sends a new version', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Auto wand', WAND);
    const luna = await farm.addPrinter('Luna auto');
    await t.settings.setFarm({ filesAutoDistribute: 'on' }, t.clock.now());
    try {
      await farm.versionAdded(plate.id);
      await until('the file', () => holds(luna.sim, 'Auto wand'));
    } finally {
      await t.settings.setFarm({ filesAutoDistribute: 'off' }, t.clock.now());
    }
  });

  it('a printer short of space is refused', async () => {
    const plate = await farm.plateOf('Too large', LARGE);
    const socks = await farm.addPrinter('Socks full', {}, undefined, (sim) => {
      sim.setDisk({ total: 100_000_000, used: 99_000_000, free: 1_000_000 });
    });
    await until('the disk', () => farm.t.farm.hostInfo(socks.id)?.disk?.freeBytes === 1_000_000);

    const response = await send('POST', `/api/plates/${plate.id}/distribute`, admin, {
      printerIds: [socks.id],
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('no_space');
    const row = (await overview(plate.id)).printers.find(
      (printer: { id: string }) => printer.id === socks.id,
    );
    expect(row.freeBytes).toBe(1_000_000);
  });

  it('a printer of another profile is refused', async () => {
    const plate = await farm.plateOf('Other profile', WAND);
    const { id } = await farm.addPrinter('No profile', { profileId: null });
    const response = await send('POST', `/api/plates/${plate.id}/distribute`, admin, {
      printerIds: [id],
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe('wrong_profile');
  });

  it('stopping a printer stops its upload and leaves no file there', async () => {
    const plate = await farm.plateOf('Stopped wand', LARGE);
    const socks = await farm.addPrinter('Socks stopped');
    const release = socks.sim.files.holdUploads();
    const { id } = await distribute(plate.id, [socks.id]);
    await until('sending', async () => (await targetOf(plate.id, socks.id))?.state === 'sending');

    const stopped = await send('POST', `/api/distributions/${id}/cancel`, admin, {
      printerId: socks.id,
    });
    release();

    expect(stopped.statusCode).toBe(200);
    await until('nothing left to do', async () => (await overview(plate.id)).distribution === null);
    expect(holds(socks.sim, 'Stopped wand')).toBe(false);
  });

  it('cancel stops the files on their way', async () => {
    const plate = await farm.plateOf('Cancelled wand', LARGE);
    const socks = await farm.addPrinter('Socks cancelled');
    const tiger = await farm.addPrinter('Tiger cancelled');
    await printing(tiger.id, tiger.sim);
    const release = socks.sim.files.holdUploads();
    const { id } = await distribute(plate.id, [socks.id, tiger.id]);
    await until('sending', async () => (await targetOf(plate.id, socks.id))?.state === 'sending');

    await send('POST', `/api/distributions/${id}/cancel`, admin, {});
    release();
    tiger.sim.finishPrint('complete');

    await until('nothing left to do', async () => (await overview(plate.id)).distribution === null);
    expect(holds(socks.sim, 'Cancelled wand')).toBe(false);
    expect(holds(tiger.sim, 'Cancelled wand')).toBe(false);
  });

  it('a broken upload is tried once more', async () => {
    const plate = await farm.plateOf('Broken wand', WAND);
    const socks = await farm.addPrinter('Socks broken');
    socks.sim.files.failUploadOnce();

    await distribute(plate.id, [socks.id]);

    await until('the retry', async () => (await targetOf(plate.id, socks.id))?.state === 'retry');
    await afterRetry('the file', () => holds(socks.sim, 'Broken wand'));
  });

  it('a second failure is failed, tells once and can be retried', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Failed wand', WAND);
    const socks = await farm.addPrinter('Socks failed');
    const mittens = await farm.addPrinter('Mittens failed');
    socks.sim.files.failUploadOnce();
    mittens.sim.files.failUploadOnce();
    const { id } = await distribute(plate.id, [socks.id, mittens.id]);
    await until('the retries', async () => {
      const states = (await t.distributions.get(id))?.targets.map((target) => target.state);
      return states?.every((state) => state === 'retry') === true;
    });

    socks.sim.files.failUploadOnce();
    mittens.sim.files.failUploadOnce();
    await afterRetry('the failures', async () => {
      const states = (await t.distributions.get(id))?.targets.map((target) => target.state);
      return states?.every((state) => state === 'failed') === true;
    });
    const seen = await overview(plate.id);
    expect(seen.distribution.targets[0].problem).toBe('unavailable');

    const failedNotes = async () => {
      const notes = (await send('GET', '/api/notifications', admin)).json();
      return (notes.items ?? notes).filter(
        (notification: { kind: string; upload: { plateId: string } | null }) =>
          notification.kind === 'distribution_failed' && notification.upload?.plateId === plate.id,
      );
    };
    await until('the notification', async () => (await failedNotes()).length > 0);
    const failed = await failedNotes();
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toBe('Mittens failed, Socks failed');
    expect(failed[0].upload).toMatchObject({ plateId: plate.id, versionNumber: 1 });

    const again = await send('POST', `/api/distributions/${id}/retry`, admin, {
      printerId: socks.id,
    });
    expect(again.statusCode).toBe(200);
    await until('the file', () => holds(socks.sim, 'Failed wand'));
    // Mittens is still failed, so the notification still says something true.
    expect((await failedNotes())[0].closedAt).toBeNull();
  });

  it('a distribution that reached every printer on a retry closes its notification', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Retried wand', WAND);
    const luna = await farm.addPrinter('Luna retried');
    const tiger = await farm.addPrinter('Tiger retried');
    for (const { sim } of [luna, tiger]) {
      sim.files.failChecksumOnce();
      sim.files.failChecksumOnce();
    }
    const { id } = await distribute(plate.id, [luna.id, tiger.id]);
    const failedNotes = async () => {
      const list = (await send('GET', '/api/notifications', admin)).json();
      return (list.items ?? list).filter(
        (note: { kind: string; upload: { plateId: string } | null }) =>
          note.kind === 'distribution_failed' && note.upload?.plateId === plate.id,
      );
    };
    await until('the notification', async () => (await failedNotes()).length > 0);
    expect((await failedNotes())[0]).toMatchObject({ closedAt: null });

    const again = await send('POST', `/api/distributions/${id}/retry`, admin, {});
    expect(again.statusCode).toBe(200);
    await until(
      'the files',
      () => holds(luna.sim, 'Retried wand') && holds(tiger.sim, 'Retried wand'),
    );
    const notes = await failedNotes();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ closedAt: expect.any(String), closedReason: 'retried' });
    expect((await t.notifications.open(['distribution_failed'])).map((n) => n.id)).not.toContain(
      notes[0].id,
    );
  });

  it('printers failing in line are one notification', async () => {
    const { t } = farm;
    await t.settings.setFarm({ printerUploadConcurrency: 1 }, t.clock.now());
    const plate = await farm.plateOf('Line of failures', WAND);
    const printers = [
      await farm.addPrinter('Fff failing'),
      await farm.addPrinter('Ggg failing'),
      await farm.addPrinter('Hhh failing'),
    ];
    for (const { sim } of printers) {
      sim.files.failChecksumOnce();
      sim.files.failChecksumOnce();
    }
    await distribute(
      plate.id,
      printers.map(({ id }) => id),
    );
    const notes = async () => {
      const list = (await send('GET', '/api/notifications', admin)).json();
      return (list.items ?? list).filter(
        (note: { kind: string; upload: { plateId: string } | null }) =>
          note.kind === 'distribution_failed' && note.upload?.plateId === plate.id,
      );
    };
    await until('the notification', async () => (await notes()).length > 0);
    await t.settings.setFarm({ printerUploadConcurrency: 2 }, t.clock.now());

    const seen = await notes();
    expect(seen).toHaveLength(1);
    expect(seen[0].reason).toBe('Fff failing, Ggg failing, Hhh failing');
  });

  it('a failure is told once the other printer only waits again', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Told while waiting', WAND);
    const socks = await farm.addPrinter('Socks told');
    const tiger = await farm.addPrinter('Tiger told');
    socks.sim.files.failChecksumOnce();
    socks.sim.files.failChecksumOnce();
    tiger.sim.files.failUploadOnce();
    const { id } = await distribute(plate.id, [socks.id, tiger.id]);
    await until('the states', async () => {
      const states = (await t.distributions.get(id))?.targets.map((target) => target.state);
      return states?.toSorted().join() === 'failed,retry';
    });

    await printing(tiger.id, tiger.sim);
    const told = async () => {
      const list = (await send('GET', '/api/notifications', admin)).json();
      return (list.items ?? list).filter(
        (note: { kind: string; upload: { plateId: string } | null }) =>
          note.kind === 'distribution_failed' && note.upload?.plateId === plate.id,
      );
    };
    await afterRetry('the notification', async () => (await told()).length === 1);
    tiger.sim.finishPrint('complete');
  });

  it('a damaged file is failed at once, after the second try of the upload', async () => {
    const plate = await farm.plateOf('Damaged wand', WAND);
    const socks = await farm.addPrinter('Socks damaged');
    socks.sim.files.failChecksumOnce();
    socks.sim.files.failChecksumOnce();

    await distribute(plate.id, [socks.id]);

    await until(
      'the failure',
      async () => (await targetOf(plate.id, socks.id))?.state === 'failed',
    );
    expect((await targetOf(plate.id, socks.id))?.problem).toBe('checksum');
  });

  it('sends no more files at once than the farm allows', async () => {
    const { t } = farm;
    await t.settings.setFarm({ printerUploadConcurrency: 1 }, t.clock.now());
    const plate = await farm.plateOf('One at a time', LARGE);
    const first = await farm.addPrinter('Aaa first');
    const second = await farm.addPrinter('Bbb second');
    const releases = [first.sim.files.holdUploads(), second.sim.files.holdUploads()];
    const { id } = await distribute(plate.id, [first.id, second.id]);

    await until('one sending', async () => {
      const targets = (await t.distributions.get(id))?.targets ?? [];
      return targets.some((target) => target.state === 'sending');
    });
    const states = (await t.distributions.get(id))?.targets.map((target) => target.state);
    expect(states?.toSorted()).toEqual(['sending', 'waiting']);
    const waiting = (await overview(plate.id)).distribution.targets.find(
      (target: Target) => target.state === 'waiting',
    );
    expect(waiting.waitingFor).toBe('turn');

    for (const release of releases) release();
    await until(
      'both files',
      () => holds(first.sim, 'One at a time') && holds(second.sim, 'One at a time'),
    );
    await t.settings.setFarm({ printerUploadConcurrency: 2 }, t.clock.now());
  });

  it('a start goes ahead of a waiting distribution', async () => {
    const { t } = farm;
    await t.settings.setFarm({ printerUploadConcurrency: 1 }, t.clock.now());
    const plate = await farm.plateOf('Line wand', LARGE);
    const urgent = await farm.plateOf('Urgent wand', WAND);
    // A distribution takes its targets in order of printer id.
    const [first, second] = [
      await farm.addPrinter('Ccc first'),
      await farm.addPrinter('Ddd second'),
    ].toSorted((a, b) => a.id.localeCompare(b.id)) as [Printer, Printer];
    const third = await farm.addPrinter('Eee start');
    const release = first.sim.files.holdUploads();
    await distribute(plate.id, [first.id, second.id]);
    await until(
      'one sending',
      async () => (await targetOf(plate.id, first.id))?.state === 'sending',
    );

    const start = farm.t.printerFileService.ensure(
      third.id,
      urgent.versionId,
      new AbortController().signal,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await start;

    expect(holds(third.sim, 'Urgent wand')).toBe(true);
    expect(holds(second.sim, 'Line wand')).toBe(false);
    await until('the rest', () => holds(second.sim, 'Line wand'));
    await t.settings.setFarm({ printerUploadConcurrency: 2 }, t.clock.now());
  });

  it('a start waits for the upload of the same version and sends nothing of its own', async () => {
    const plate = await farm.plateOf('Same wand', LARGE);
    const luna = await farm.addPrinter('Luna same');
    const release = luna.sim.files.holdUploads();
    await distribute(plate.id, [luna.id]);
    await until('sending', async () => (await targetOf(plate.id, luna.id))?.state === 'sending');

    const start = farm.t.printerFileService.ensure(
      luna.id,
      plate.versionId,
      new AbortController().signal,
    );
    release();
    const placed = await start;

    expect(placed.uploaded).toBe(false);
    expect(luna.sim.files.uploads).toHaveLength(1);
  });

  it('a shared folder gets the file once, through a printer that is free', async () => {
    const { t } = farm;
    const plate = await farm.plateOf('Shared wand', WAND);
    const owner = await farm.addPrinter('Owner shared');
    const sharer = await farm.addPrinter('Sharer shared');
    await t.printers.update(sharer.id, { filesFromPrinterId: owner.id });
    await printing(owner.id, owner.sim);

    const { id } = await distribute(plate.id, [owner.id, sharer.id]);

    const stored = await t.distributions.get(id);
    expect(stored?.targets.map((target) => target.printerId)).toEqual([owner.id]);
    // The owner prints, so the file goes through the sharer's own way to the folder.
    await until('the file', () => holds(sharer.sim, 'Shared wand'));
    const seen = await overview(plate.id);
    const rows = seen.printers.filter((printer: { id: string }) =>
      [owner.id, sharer.id].includes(printer.id),
    );
    expect(rows.map((row: { folderOwnerId: string }) => row.folderOwnerId)).toEqual([
      owner.id,
      owner.id,
    ]);
    owner.sim.finishPrint('complete');
  });

  it('a printer outside PB_PRINT_WRITE_HOSTS is skipped', async () => {
    const closed = await printFarm({ printWriteHosts: ['printer.example'] });
    try {
      await closed.t.createUser('tabby', 'purr-purr', ['admin']);
      const session = await closed.t.login('tabby', 'purr-purr');
      const plate = await closed.plateOf('Closed wand', WAND);
      const luna = await closed.addPrinter('Luna closed');

      const seen = await closed.t.app.inject({
        method: 'GET',
        url: `/api/plates/${plate.id}/printers-with-files`,
        cookies: { pb_session: session },
      });
      expect(seen.json().printers[0]).toMatchObject({ id: luna.id, writable: false });

      const sent = await closed.t.app.inject({
        method: 'POST',
        url: `/api/plates/${plate.id}/distribute`,
        cookies: { pb_session: session },
        payload: { printerIds: [luna.id] },
      });
      expect(sent.statusCode).toBe(409);
      expect(sent.json().code).toBe('print_writes_off');
    } finally {
      await closed.close();
    }
  });

  it('needs files.distribute to send, not to look', async () => {
    const plate = await farm.plateOf('Viewer wand', WAND);
    const seen = await send('GET', `/api/plates/${plate.id}/printers-with-files`, viewer);
    expect(seen.statusCode).toBe(200);
    const sent = await send('POST', `/api/plates/${plate.id}/distribute`, viewer, {
      printerIds: [],
    });
    expect(sent.statusCode).toBe(403);
  });
});
