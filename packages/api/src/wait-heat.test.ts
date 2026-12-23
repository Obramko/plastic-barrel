import { FakeClock, type PowerClaim, StartRefused } from '@plastic-barrel/core';
import { describe, expect, it } from 'vitest';
import { WaitHeat } from './wait-heat.ts';

const NOW = new Date('2026-11-24T10:00:00Z');

/** Whiskers waits for its visit; the farm has power for it unless `room` is false. */
function heat(
  options: { room?: boolean; homes?: boolean; refuses?: boolean; prepared?: boolean } = {},
) {
  const sent: string[] = [];
  const released: string[] = [];
  const waitHeat = new WaitHeat({
    dispatcher: {
      warm: async (printerId, bedTempC, overPreparation) => {
        if (options.refuses) throw new StartRefused('Whiskers is not ready');
        const over = overPreparation ? ' over its preparation' : '';
        sent.push(`warm ${printerId} ${bedTempC}${over}`);
      },
      heatersOff: async (printerId) => {
        sent.push(`off ${printerId}`);
      },
      home: async (printerId) => {
        sent.push(`home ${printerId}`);
      },
    },
    power: {
      tryClaim: (printerId) =>
        options.room === false
          ? null
          : ({
              printerId,
              purpose: 'preheat',
              sourceId: 'wall',
              release: () => released.push(printerId),
              handOverToPreheat: () => {},
            } as unknown as PowerClaim),
    },
    farm: {
      printerSettings: () =>
        ({ homeWhileHeating: { value: options.homes ? 'on' : 'off', from: 'model' } }) as never,
    },
    prepared: () => options.prepared === true,
    clock: new FakeClock(NOW),
    onError: (error) => {
      throw error;
    },
  });
  return { waitHeat, sent, released };
}

describe('the heat of a printer that waits for its visit (rethink spec 7.3a)', () => {
  it('heats the bed once, with the farm’s power, and homes when the printer homes while heating', async () => {
    const { waitHeat, sent } = heat({ homes: true });
    await waitHeat.start('whiskers', 60);
    await waitHeat.start('whiskers', 60);
    expect(sent).toEqual(['warm whiskers 60', 'home whiskers']);
    expect(waitHeat.warming()).toEqual(['whiskers']);
  });

  it('does not home a printer that does not home while heating', async () => {
    const { waitHeat, sent } = heat();
    await waitHeat.start('whiskers', 60);
    expect(sent).toEqual(['warm whiskers 60']);
  });

  it('takes over the heat the printer’s own preparation left on', async () => {
    const { waitHeat, sent } = heat({ prepared: true });
    await waitHeat.start('whiskers', 60);
    expect(sent).toEqual(['warm whiskers 60 over its preparation']);
  });

  it('heats nothing without power to spare', async () => {
    const { waitHeat, sent } = heat({ room: false });
    await waitHeat.start('whiskers', 60);
    expect(sent).toEqual([]);
    expect(waitHeat.warming()).toEqual([]);
  });

  it('frees the power when the printer refuses the heat', async () => {
    const { waitHeat, released } = heat({ refuses: true });
    await waitHeat.start('whiskers', 60);
    expect(released).toEqual(['whiskers']);
    expect(waitHeat.warming()).toEqual([]);
  });

  it('switches the heat off and frees the power when the wait ends without a start', async () => {
    const { waitHeat, sent, released } = heat();
    await waitHeat.start('whiskers', 60);
    await waitHeat.stop('whiskers');
    expect(sent).toEqual(['warm whiskers 60', 'off whiskers']);
    expect(released).toEqual(['whiskers']);
    expect(waitHeat.warming()).toEqual([]);
  });

  it('leaves the heat and the power to the start that follows', async () => {
    const { waitHeat, sent, released } = heat();
    await waitHeat.start('whiskers', 60);
    waitHeat.handOver('whiskers');
    expect(sent).toEqual(['warm whiskers 60']);
    expect(released).toEqual([]);
    expect(waitHeat.warming()).toEqual([]);
  });
});
