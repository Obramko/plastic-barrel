import { describe, expect, it } from 'vitest';
import { emptySnapshot } from './adapter.ts';

describe('emptySnapshot', () => {
  it('starts as connecting with no data', () => {
    expect(emptySnapshot()).toEqual({
      connection: 'connecting',
      klippy: null,
      stateMessage: null,
      displayMessage: null,
      job: {
        state: 'standby',
        filename: null,
        progress: null,
        printDurationS: null,
        estimatedTotalS: null,
        pauseCause: null,
        message: null,
        excludedObjects: null,
      },
      heaters: [],
      sensors: [],
      filamentSensors: [],
      steppersEnabled: null,
      axisLimits: null,
      activeTool: null,
      health: { host: null, drivers: [], softwareWarnings: [] },
    });
  });

  it('takes a connection state', () => {
    expect(emptySnapshot('unreachable').connection).toBe('unreachable');
  });
});
