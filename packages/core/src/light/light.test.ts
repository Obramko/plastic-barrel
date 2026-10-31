import { describe, expect, it } from 'vitest';
import {
  type LightDescriptor,
  lightCamerasMissing,
  lightsFor,
  type ResolvedLight,
  resolveLights,
  type SharedLight,
} from './light.ts';

function descriptor(name: string, overrides: Partial<LightDescriptor> = {}): LightDescriptor {
  return {
    name,
    kind: 'klipper_pin',
    params: { pin: 'case_light' },
    cameras: [],
    disabled: false,
    tuning: {},
    ...overrides,
  };
}

function resolved(overrides: Partial<ResolvedLight> = {}): ResolvedLight {
  return {
    id: 'mittens:Head',
    printerIds: ['mittens'],
    shared: false,
    name: 'Head',
    kind: 'klipper_pin',
    params: { pin: 'case_light' },
    cameras: [],
    tuning: {},
    drivingPrinterId: 'mittens',
    ...overrides,
  };
}

function resolve(input: Partial<Parameters<typeof resolveLights>[0]> = {}): ResolvedLight[] {
  return resolveLights({
    printerId: 'mittens',
    model: [],
    profile: [],
    printer: [],
    shared: [],
    ...input,
  });
}

describe('resolveLights', () => {
  it("a profile light replaces the model's light of the same name", () => {
    const lights = resolve({
      model: [descriptor('Head', { params: { pin: 'model_pin' } })],
      profile: [descriptor('Head', { kind: 'klipper_led', params: { led: 'profile_led' } })],
    });
    expect(lights).toHaveLength(1);
    expect(lights[0]).toMatchObject({
      name: 'Head',
      kind: 'klipper_led',
      params: { led: 'profile_led' },
    });
  });

  it('a printer light replaces the profile light of the same name', () => {
    const lights = resolve({
      profile: [descriptor('Head', { params: { pin: 'profile_pin' } })],
      printer: [descriptor('Head', { params: { pin: 'printer_pin' } })],
    });
    expect(lights).toHaveLength(1);
    expect(lights[0]?.params).toEqual({ pin: 'printer_pin' });
  });

  it('a printer light with disabled true removes the light', () => {
    const lights = resolve({
      model: [descriptor('Head'), descriptor('Frame')],
      printer: [descriptor('Head', { disabled: true })],
    });
    expect(lights.map((light) => light.name)).toEqual(['Frame']);
  });

  it('two lights with different names both stay', () => {
    const lights = resolve({
      model: [descriptor('Head')],
      profile: [descriptor('Frame')],
    });
    expect(lights.map((light) => light.name).sort()).toEqual(['Frame', 'Head']);
  });

  it('an own light has the printer id in its id', () => {
    const [light] = resolve({ model: [descriptor('Head')] });
    expect(light).toMatchObject({ id: 'mittens:Head', printerIds: ['mittens'], shared: false });
  });

  it('a shared light serves every printer it lists', () => {
    const shared: SharedLight = {
      id: 'shared-1',
      name: 'Frame',
      kind: 'wled_http',
      params: { address: 'http://strip.local' },
      cameras: [],
      tuning: {},
      printerIds: ['mittens', 'whiskers'],
      drivingPrinterId: 'whiskers',
    };
    for (const printerId of ['mittens', 'whiskers']) {
      const lights = resolve({ printerId, shared: [shared] });
      expect(lights).toHaveLength(1);
      expect(lights[0]).toMatchObject({
        id: 'shared-1',
        shared: true,
        printerIds: ['mittens', 'whiskers'],
      });
    }
    expect(resolve({ printerId: 'tigger', shared: [shared] })).toEqual([]);
  });
});

describe('lightsFor', () => {
  const cameras = ['Whisker cam', 'Paw cam'];

  it('returns a light with an empty camera list for any camera', () => {
    const lights = [resolved()];
    expect(lightsFor(lights, 'mittens', 'Paw cam', cameras)).toEqual(lights);
  });

  it('returns only the lights that name the camera', () => {
    const head = resolved({ name: 'Head', cameras: ['Whisker cam'] });
    const frame = resolved({ id: 'mittens:Frame', name: 'Frame', cameras: ['Paw cam'] });
    expect(lightsFor([head, frame], 'mittens', 'Whisker cam', cameras)).toEqual([head]);
  });

  it('a light naming a camera the printer lacks lights nothing', () => {
    const lights = [resolved({ cameras: ['Ghost cam'] })];
    expect(lightsFor(lights, 'mittens', 'Whisker cam', cameras)).toEqual([]);
  });

  it('returns nothing for a camera the printer lacks', () => {
    expect(lightsFor([resolved()], 'mittens', 'Ghost cam', cameras)).toEqual([]);
  });

  it('skips lights that serve other printers', () => {
    const lights = [resolved({ id: 'whiskers:Head', printerIds: ['whiskers'] })];
    expect(lightsFor(lights, 'mittens', 'Whisker cam', cameras)).toEqual([]);
  });
});

describe('lightCamerasMissing', () => {
  const cameras = ['Whisker cam'];

  it('is false for a light without named cameras', () => {
    expect(lightCamerasMissing(resolved(), cameras)).toBe(false);
  });

  it('is false when one named camera exists', () => {
    expect(lightCamerasMissing(resolved({ cameras: ['Ghost cam', 'Whisker cam'] }), cameras)).toBe(
      false,
    );
  });

  it('is true when none of the named cameras exists', () => {
    expect(lightCamerasMissing(resolved({ cameras: ['Ghost cam'] }), cameras)).toBe(true);
  });
});
