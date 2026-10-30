import { describe, expect, it } from 'vitest';
import type { BedMeshReading } from './bed-level.ts';
import { classifyMeshUpdate } from './bed-mesh-filter.ts';

const fresh = [
  [0.012, 0.034, 0.021],
  [0.005, 0.018, 0.027],
  [-0.004, 0.009, 0.015],
];

function reading(overrides: Partial<BedMeshReading> = {}): BedMeshReading {
  return {
    matrix: fresh,
    min: [10, 10],
    max: [230, 230],
    profileName: null,
    savedProfiles: {},
    ...overrides,
  };
}

const idle = { previousQuick: null, ownRunActive: false };

describe('classifyMeshUpdate', () => {
  it('ignores an empty matrix', () => {
    expect(classifyMeshUpdate(reading({ matrix: [] }), idle)).toEqual({
      record: false,
      reason: 'empty',
    });
    expect(classifyMeshUpdate(reading({ matrix: [[]] }), idle)).toEqual({
      record: false,
      reason: 'empty',
    });
  });

  it('ignores an empty matrix before any other reason', () => {
    const verdict = classifyMeshUpdate(reading({ matrix: [[]] }), {
      previousQuick: [[]],
      ownRunActive: true,
    });
    expect(verdict).toEqual({ record: false, reason: 'empty' });
  });

  it("ignores updates while the farm's own run is active, even a fresh matrix", () => {
    expect(classifyMeshUpdate(reading(), { previousQuick: null, ownRunActive: true })).toEqual({
      record: false,
      reason: 'own_run',
    });
  });

  it('ignores a matrix equal to the previous quick mesh', () => {
    const previousQuick = fresh.map((row) => [...row]);
    expect(classifyMeshUpdate(reading(), { previousQuick, ownRunActive: false })).toEqual({
      record: false,
      reason: 'same_as_previous',
    });
  });

  it('ignores a matrix equal to a saved profile when there is no previous mesh', () => {
    const copied = reading({
      profileName: 'default',
      savedProfiles: { default: fresh.map((row) => [...row]) },
    });
    expect(classifyMeshUpdate(copied, idle)).toEqual({
      record: false,
      reason: 'saved_profile',
    });
  });

  it('ignores a matrix equal to any saved profile, not only the active one', () => {
    const copied = reading({
      profileName: null,
      savedProfiles: {
        plastic_barrel: [[0.5, 0.6]],
        default: fresh.map((row) => [...row]),
      },
    });
    expect(classifyMeshUpdate(copied, idle)).toEqual({
      record: false,
      reason: 'saved_profile',
    });
  });

  it('records a matrix that differs from the previous one in the last digit', () => {
    const previousQuick = [
      [0.012, 0.034, 0.021],
      [0.005, 0.018, 0.027],
      [-0.004, 0.009, 0.016],
    ];
    expect(classifyMeshUpdate(reading(), { previousQuick, ownRunActive: false })).toEqual({
      record: true,
    });
  });

  it('records the first mesh ever when no profile matches', () => {
    const other = reading({ savedProfiles: { default: [[0.1, 0.2]] } });
    expect(classifyMeshUpdate(other, idle)).toEqual({ record: true });
  });

  it('records an adaptive mesh with 3x3 points like any other', () => {
    const adaptive = reading({
      matrix: [
        [0.01, 0.02, 0.015],
        [0.0, 0.011, 0.02],
        [-0.01, 0.0, 0.012],
      ],
      min: [60, 60],
      max: [180, 180],
    });
    expect(classifyMeshUpdate(adaptive, { previousQuick: fresh, ownRunActive: false })).toEqual({
      record: true,
    });
  });
});
