import { playerFixtures as cats } from '@plastic-barrel/core/testing';
import { describe, expect, it } from 'vitest';
import { OutsideRequests } from './outside-requests.ts';
import type { PlayerSnapshot } from './player-input.ts';

const input = cats.input(cats.at('21:00'), [], []);
const snapshot = { input } as unknown as PlayerSnapshot;
const whiskers = { printerId: 'whiskers', queueIds: ['Night'], walked: [] };
const mittens = { printerId: 'mittens', queueIds: ['Night'], walked: [] };

describe('the open requests of outside schedulers (rethink spec 11.6d)', () => {
  it('opens one request, keeps it while it asks the same, and announces each new one', () => {
    const requests = new OutsideRequests();
    const heard: string[] = [];
    requests.onOpen((request) => heard.push(request.printers.map((p) => p.printerId).join()));
    const first = requests.open('night-owl', [whiskers], input, snapshot, 'a', cats.at('21:00'));
    expect(requests.open('night-owl', [whiskers], input, snapshot, 'a', cats.at('21:01'))).toBe(
      first,
    );
    const second = requests.open(
      'night-owl',
      [whiskers, mittens],
      input,
      snapshot,
      'b',
      cats.at('21:02'),
    );
    expect(second.id).not.toBe(first.id);
    expect(heard).toEqual(['whiskers', 'whiskers,mittens']);
    // Whiskers waits since the first request, Mittens since the second.
    expect(requests.waiting('night-owl')).toEqual({
      since: cats.at('21:00'),
      printerIds: ['whiskers', 'mittens'],
    });
  });

  it('a printer answered waits no more; the last one answered closes the request', () => {
    const requests = new OutsideRequests();
    requests.open('night-owl', [whiskers, mittens], input, snapshot, 'a', cats.at('21:00'));
    requests.answered('night-owl', 'whiskers');
    expect(requests.asked('night-owl', 'whiskers')).toBeNull();
    expect(requests.asked('night-owl', 'mittens')).toEqual(mittens);
    requests.answered('night-owl', 'mittens');
    expect(requests.current('night-owl')).toBeNull();
    expect(requests.waiting('night-owl')).toBeNull();
  });
});
