import { FakeClock } from '@plastic-barrel/core';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeFetch, TEST_NOW } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { PrinterPathLine } from './PrinterPathLine.tsx';

const TOM = '00000000-0000-4000-8000-00000000aaaa';
const WHISKERS = '00000000-0000-4000-8000-00000000bbbb';
const PROFILE = '00000000-0000-4000-8000-00000000cccc';

function open(printerId: string) {
  const fetch = fakeFetch((_method, path) => {
    if (path === '/api/plates') {
      return { status: 200, body: [{ printerProfileId: PROFILE, versions: [{ id: 'version' }] }] };
    }
    if (path === `/api/printers/${printerId}/printer-path`) {
      return {
        status: 200,
        body: {
          path: 'farm/Wand handles x4 v1.gcode',
          sharedFolder: {
            owner: { id: WHISKERS, name: 'Whiskers' },
            sharers: [{ id: TOM, name: 'Tom' }],
          },
        },
      };
    }
    return { status: 404 };
  });
  renderInApp(<PrinterPathLine printerId={printerId} profileId={PROFILE} />, {
    fetch,
    clock: new FakeClock(TEST_NOW),
  });
}

describe('PrinterPathLine', () => {
  it('a printer on another printer’s folder says whose prefix and names apply', async () => {
    open(TOM);
    expect(await screen.findByText('farm/Wand handles x4 v1.gcode')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This printer uses the folder of Whiskers, so that printer’s path prefix and file names apply.',
      ),
    ).toBeInTheDocument();
  });

  it('the owner of the folder says its prefix and names reach the others', async () => {
    open(WHISKERS);
    expect(
      await screen.findByText(
        'The folder is shared with Tom: this printer’s path prefix and file names apply there too.',
      ),
    ).toBeInTheDocument();
  });
});
