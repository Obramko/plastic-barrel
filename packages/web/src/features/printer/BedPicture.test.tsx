import { FakeClock } from '@plastic-barrel/core';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, printer, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { BedPicture } from './BedPicture.tsx';

const luna = printer({ id: '00000000-0000-4000-8000-000000000021', name: 'Luna' });
const PATH = `/api/printers/${luna.id}/bed-check/picture`;

function open(reason: string, found = true) {
  const fetch = fakeFetch((_method, path) =>
    path === PATH && found
      ? {
          status: 200,
          body: 'a cat wand handle',
          headers: { 'content-type': 'image/jpeg', 'last-modified': TEST_NOW.toUTCString() },
        }
      : { status: 404, body: { error: 'Not here' } },
  );
  renderInApp(<BedPicture printer={{ ...luna, needsCheck: { reason } }} />, {
    clock: new FakeClock(TEST_NOW),
    fetch,
  });
  return fetch;
}

const asked = (fetch: ReturnType<typeof open>) => fetch.calls.some(({ path }) => path === PATH);

describe('BedPicture', () => {
  beforeEach(() => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1280, height: 720 }));
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: () => 'blob:bed', revokeObjectURL: () => {} }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows what the camera saw and when', async () => {
    open('bed_not_empty');
    expect(
      await screen.findByRole('button', {
        name: /Open on the full screen: Luna’s camera, \d\d:\d\d/,
      }),
    ).toBeVisible();
    expect(screen.getByText(/^Luna’s camera, \d\d:\d\d$/)).toBeVisible();
  });

  it('shows nothing once the server has no picture', async () => {
    const fetch = open('bed_not_empty', false);
    await waitFor(() => expect(asked(fetch)).toBe(true));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks for nothing when the check has another reason', async () => {
    const fetch = open('print_failed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked(fetch)).toBe(false);
  });
});
