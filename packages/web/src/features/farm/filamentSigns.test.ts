import { describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { printer, printing } from '../../test/fixtures.ts';
import { filamentSigns } from './filamentSigns.ts';

type Sensor = PrinterView['snapshot']['filamentSensors'][number];

const LOADED: Sensor = { name: 'runout', kind: 'switch', enabled: true, filamentDetected: true };
const EMPTY: Sensor = { ...LOADED, filamentDetected: false };
const OFF: Sensor = { ...EMPTY, enabled: false };
const STILL: Sensor = { ...EMPTY, name: 'encoder', kind: 'motion' };
const HEAD = { spool: null, untracked: null, untrackedLast: null, empty: null };

function withSensors(sensors: Sensor[], base: PrinterView = printer()): PrinterView {
  return { ...base, snapshot: { ...base.snapshot, filamentSensors: sensors } };
}

/** Tiger with two heads, the sensor `left` on T0 and `right` on T1. */
function twoHeads(left: Sensor, right: Sensor, base: PrinterView = printer()): PrinterView {
  return {
    ...withSensors(
      [
        { ...left, name: 'left' },
        { ...right, name: 'right' },
      ],
      base,
    ),
    tools: [
      { ...HEAD, tool: 0 },
      { ...HEAD, tool: 1 },
    ],
    sensorTools: { left: 0, right: 1 },
  };
}

const states = (view: PrinterView, lacking?: readonly number[]) =>
  filamentSigns(view, lacking).map(({ tool, state }) => [tool, state]);

describe('filamentSigns', () => {
  it('has none for a printer without a sensor', () => {
    expect(filamentSigns(printer())).toEqual([]);
  });

  it('sees filament', () => {
    expect(states(withSensors([LOADED]))).toEqual([[null, 'loaded']]);
  });

  it('says a switched-off sensor is off, whatever it reads', () => {
    expect(states(withSensors([OFF]))).toEqual([[null, 'off']]);
    expect(states(withSensors([{ ...OFF, filamentDetected: true }]))).toEqual([[null, 'off']]);
  });

  it.each([
    { connection: 'unreachable' as const },
    { connection: 'connecting' as const },
    { klippy: 'shutdown' as const },
  ])('does not know once the printer stopped answering: %o', (lost) => {
    const view = withSensors([EMPTY]);
    expect(states({ ...view, snapshot: { ...view.snapshot, ...lost } })).toEqual([
      [null, 'unknown'],
    ]);
  });

  describe('an empty sensor', () => {
    it('is needed on a printer in auto, which has to print', () => {
      expect(states(withSensors([EMPTY], printer({ mode: 'auto' })))).toEqual([[null, 'needed']]);
    });

    it('is no error on an idle printer in manual, nor on one out of service', () => {
      expect(states(withSensors([EMPTY], printer({ mode: 'manual' })))).toEqual([[null, 'empty']]);
      expect(states(withSensors([EMPTY], printer({ mode: 'out_of_service' })))).toEqual([
        [null, 'empty'],
      ]);
    });

    it('is needed while a print runs or stands paused, in manual too', () => {
      const running = printing({ mode: 'manual' });
      expect(states(withSensors([EMPTY], running))).toEqual([[null, 'needed']]);
      expect(states(withSensors([EMPTY], { ...running, state: 'paused' }))).toEqual([
        [null, 'needed'],
      ]);
    });

    it('is needed in manual after a print ended on the last of the filament', () => {
      const view = printer({ mode: 'manual', filamentOut: true });
      expect(states(withSensors([EMPTY], view))).toEqual([[null, 'needed']]);
    });
  });

  describe('a printer with several heads', () => {
    it('gives each head its own sign, the lowest first', () => {
      const view = twoHeads(LOADED, EMPTY);
      const turned = { ...view, sensorTools: { left: 1, right: 0 } };
      expect(states(view)).toEqual([
        [0, 'loaded'],
        [1, 'empty'],
      ]);
      expect(states(turned)).toEqual([
        [0, 'empty'],
        [1, 'loaded'],
      ]);
    });

    it('needs filament on an empty head only when nothing starts because of it', () => {
      expect(states(twoHeads(LOADED, EMPTY), [1])).toEqual([
        [0, 'loaded'],
        [1, 'needed'],
      ]);
    });

    it('needs filament on the head that prints, not on the other one', () => {
      const view = twoHeads(EMPTY, EMPTY, printing());
      const onT1 = { ...view, snapshot: { ...view.snapshot, activeTool: 1 } };
      expect(states(onT1)).toEqual([
        [0, 'empty'],
        [1, 'needed'],
      ]);
    });

    it('puts a sensor of the whole printer before the heads', () => {
      const view = { ...twoHeads(LOADED, LOADED), sensorTools: { right: 1 } };
      expect(states(view)).toEqual([
        [null, 'loaded'],
        [1, 'loaded'],
      ]);
    });
  });

  describe('several sensors on one head', () => {
    it('believes the empty one', () => {
      expect(states(withSensors([LOADED, { ...EMPTY, name: 'tower' }]))).toEqual([
        [null, 'needed'],
      ]);
    });

    it('leaves out the one that is switched off', () => {
      expect(states(withSensors([LOADED, { ...OFF, name: 'tower' }]))).toEqual([[null, 'loaded']]);
    });

    it('keeps every sensor with the sign, for its words', () => {
      const [sign] = filamentSigns(withSensors([LOADED, STILL]));
      expect(sign?.sensors.map(({ name }) => name)).toEqual(['runout', 'encoder']);
    });
  });

  describe('a sensor that feels the filament move', () => {
    it('says it is stuck while a print stands paused', () => {
      const paused = { ...printing(), state: 'paused' as const };
      expect(states(withSensors([LOADED, STILL], paused))).toEqual([[null, 'stuck']]);
    });

    it('says nothing against a switch that sees filament while nothing prints', () => {
      expect(states(withSensors([LOADED, STILL]))).toEqual([[null, 'loaded']]);
    });

    it('does not call an idle printer in auto empty', () => {
      expect(states(withSensors([STILL]))).toEqual([[null, 'still']]);
    });
  });
});
