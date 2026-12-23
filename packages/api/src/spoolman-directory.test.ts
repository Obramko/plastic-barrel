import { FakeClock, type SpoolmanFilament } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { SpoolmanAuthError, type SpoolmanClient } from './spoolman-client.ts';
import { createSpoolmanDirectory } from './spoolman-directory.ts';

const BLACK: SpoolmanFilament = {
  id: '1',
  name: 'Cat PLA Black',
  vendor: null,
  material: 'PLA',
  colourHex: '#000000',
  multiColourHexes: null,
  multiColourKind: null,
};

/** A Spoolman behind a fake client that counts calls and can be taken down. */
function fakeSpoolman() {
  const state = {
    calls: 0,
    down: false,
    filaments: [BLACK],
    written: [] as Array<[string, number]>,
    archived: [] as string[],
    usedG: 200,
    slowReply: Promise.resolve(),
  };
  const client: SpoolmanClient = {
    info: async () => ({ version: '0.22.1' }),
    filaments: async () => {
      state.calls++;
      if (state.down) throw new Error('down');
      return state.filaments;
    },
    spools: async () => {
      state.calls++;
      if (state.down) throw new Error('down');
      const { usedG } = state;
      // The answer was made before the reply arrives.
      await state.slowReply;
      return [{ id: '11', filamentId: '1', remainingG: 1000 - usedG, usedG, registeredAt: null }];
    },
    archivedSpools: async () => {
      state.calls++;
      if (state.down) throw new Error('down');
      return [
        {
          id: '9',
          filamentId: '1',
          initialG: 1000,
          usedG: 950,
          firstUsedAt: null,
          lastUsedAt: null,
        },
      ];
    },
    setFilamentDensity: async (id, density) => {
      if (state.down) throw new Error('down');
      state.written.push([id, density]);
      state.filaments = state.filaments.map((f) => (f.id === id ? { ...f, density } : f));
    },
    spool: async (id) => {
      state.calls++;
      if (state.down) throw new Error('down');
      const archived = state.archived.includes(id);
      return { id, filamentId: '1', remainingG: 0, usedG: 1000, registeredAt: null, archived };
    },
    setSpoolUsed: async (id, usedG) => {
      if (state.down) throw new Error('down');
      state.usedG = usedG;
      return { id, filamentId: '1', remainingG: 1000 - usedG, usedG, registeredAt: null };
    },
    archiveSpool: async (id) => {
      if (state.down) throw new Error('down');
      state.archived.push(id);
    },
  };
  return { state, client };
}

function setup(url: string | null) {
  const clock = new FakeClock(new Date('2026-11-04T10:00:00Z'));
  const spoolman = fakeSpoolman();
  const directory = createSpoolmanDirectory({
    spoolman: async () => (url === null ? null : { url, username: null, password: null }),
    connect: () => spoolman.client,
    clock,
  });
  return { clock, spoolman, directory };
}

describe('createSpoolmanDirectory', () => {
  it('a second call within a minute asks nobody', async () => {
    const { clock, spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.reload();
    expect(await directory.filaments()).toEqual([BLACK]);
    clock.advance(59_000);
    expect(await directory.filaments()).toEqual([BLACK]);
    expect(spoolman.state.calls).toBe(1);
    clock.advance(2_000);
    await directory.filaments();
    expect(spoolman.state.calls).toBe(2);
    expect(directory.status()).toBe('available');
    expect(directory.lastRead()).toEqual({
      at: new Date('2026-11-04T10:01:01Z'),
      filaments: 1,
      spools: null,
    });
  });

  it('with Spoolman down the last list stays', async () => {
    const { clock, spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.reload();
    expect(await directory.spools()).toHaveLength(1);
    spoolman.state.down = true;
    clock.advance(61_000);
    expect(await directory.spools()).toHaveLength(1);
    expect(directory.status()).toBe('unavailable');
    expect(await directory.filaments()).toBeNull();
  });

  it('without a Spoolman the status is unconfigured', async () => {
    const { spoolman, directory } = setup(null);
    await directory.reload();
    expect(directory.status()).toBe('unconfigured');
    expect(await directory.filaments()).toBeNull();
    expect(await directory.spools()).toBeNull();
    expect(spoolman.state.calls).toBe(0);
  });

  it('a refused login is its own state, not unavailable', async () => {
    const { clock, spoolman, directory } = setup('http://10.0.0.5:7912');
    spoolman.client.filaments = async () => {
      throw new SpoolmanAuthError('Spoolman refused the login or password (401)');
    };
    await directory.reload();
    expect(await directory.filaments()).toBeNull();
    expect(directory.status()).toBe('rejected');
    spoolman.client.filaments = async () => [BLACK];
    clock.advance(61_000);
    await directory.filaments();
    expect(directory.status()).toBe('available');
  });

  it('keeps archived spools for a minute too, apart from the status', async () => {
    const { clock, spoolman, directory } = setup('http://10.0.0.5:7912');
    expect(await directory.archivedSpools()).toHaveLength(1);
    expect(await directory.archivedSpools()).toHaveLength(1);
    expect(spoolman.state.calls).toBe(1);
    spoolman.state.down = true;
    clock.advance(61_000);
    expect(await directory.archivedSpools()).toHaveLength(1);
    expect(await directory.filaments()).toBeNull();
  });

  it('writes a density and reads Spoolman again at once', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    expect(await directory.filaments()).toEqual([BLACK]);
    await directory.archivedSpools();
    await directory.setFilamentDensity('1', 1.305);
    expect(spoolman.state.written).toEqual([['1', 1.305]]);
    expect(await directory.filaments()).toEqual([{ ...BLACK, density: 1.305 }]);
    await directory.archivedSpools();
    expect(spoolman.state.calls).toBe(4);
  });

  it('a density write fails without a Spoolman, and when it is down', async () => {
    await expect(setup(null).directory.setFilamentDensity('1', 1.3)).rejects.toThrow();
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    spoolman.state.down = true;
    await expect(directory.setFilamentDensity('1', 1.3)).rejects.toThrow('down');
  });

  it('reads one spool from Spoolman each time, and archiving it drops the cached lists', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.spools();
    expect(await directory.spool('11')).toMatchObject({ remainingG: 0, archived: false });
    await directory.archiveSpool('11');
    expect(await directory.spool('11')).toMatchObject({ archived: true });
    await directory.spools();
    expect(spoolman.state.calls).toBe(4);
    await expect(setup(null).directory.archiveSpool('11')).rejects.toThrow();
    await expect(setup(null).directory.spool('11')).rejects.toThrow();
  });

  it('puts a used weight it wrote into the list, as a new list', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    const before = await directory.spools();
    expect(await directory.setSpoolUsed('11', 210)).toMatchObject({ usedG: 210 });
    const after = await directory.spools();
    expect(after).toMatchObject([{ id: '11', usedG: 210, remainingG: 790 }]);
    expect(after).not.toBe(before);
    expect(before).toMatchObject([{ usedG: 200 }]);
    expect(spoolman.state.calls).toBe(1);
    await expect(setup(null).directory.setSpoolUsed('11', 210)).rejects.toThrow();
  });

  it('a list asked for before a write and answered after it does not bring the old weight back', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.reload();
    let reply = () => {};
    spoolman.state.slowReply = new Promise((resolve) => {
      reply = resolve;
    });
    const asked = directory.spools();
    const written = directory.setSpoolUsed('11', 210);
    const during = directory.spools();
    reply();
    await Promise.all([asked, written, during]);
    expect(await directory.spools()).toMatchObject([{ usedG: 210 }]);
  });

  it('reads one spool only after a list under way', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    const order: string[] = [];
    await directory.reload();
    let reply = () => {};
    spoolman.state.slowReply = new Promise((resolve) => {
      reply = resolve;
    });
    const list = directory.spools().then(() => order.push('list'));
    const one = directory.spool('11').then(() => order.push('spool'));
    reply();
    await Promise.all([list, one]);
    expect(order).toEqual(['list', 'spool']);
  });

  it('reads one spool only after a write under way', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.reload();
    const write = spoolman.client.setSpoolUsed;
    const order: string[] = [];
    let reply = () => {};
    const slow = new Promise<void>((resolve) => {
      reply = resolve;
    });
    spoolman.client.setSpoolUsed = async (id, usedG) => {
      await slow;
      order.push('write');
      return write(id, usedG);
    };
    const written = directory.setSpoolUsed('11', 210);
    const one = directory.spool('11').then(() => order.push('spool'));
    reply();
    await Promise.all([written, one]);
    expect(order).toEqual(['write', 'spool']);
  });

  it('reloading drops the cached lists', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.reload();
    await directory.filaments();
    await directory.reload();
    await directory.filaments();
    expect(spoolman.state.calls).toBe(2);
  });

  it('refreshing asks Spoolman for both lists now, within the minute too', async () => {
    const { clock, spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.filaments();
    await directory.spools();
    clock.advance(5_000);
    const green = { ...BLACK, id: '2', name: 'Cat PLA Green' };
    spoolman.state.filaments = [BLACK, green];
    await directory.refresh();
    expect(spoolman.state.calls).toBe(4);
    expect(await directory.filaments()).toEqual([BLACK, green]);
    expect(spoolman.state.calls).toBe(4);
    expect(directory.lastRead().at).toEqual(new Date('2026-11-04T10:00:05Z'));
  });

  it('refreshing waits for a read under way and then asks again', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    const first = directory.filaments();
    const refreshed = directory.refresh();
    await first;
    await refreshed;
    // The read under way, then filaments and spools again.
    expect(spoolman.state.calls).toBe(3);
  });

  it('refreshing with Spoolman down keeps the last lists', async () => {
    const { spoolman, directory } = setup('http://10.0.0.5:7912');
    await directory.spools();
    spoolman.state.down = true;
    await directory.refresh();
    expect(directory.status()).toBe('unavailable');
    expect(await directory.spools()).toHaveLength(1);
    await setup(null).directory.refresh();
  });
});
