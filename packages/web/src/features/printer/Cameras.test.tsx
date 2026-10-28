import { FakeClock } from '@plastic-barrel/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { printer } from '../../test/fixtures.ts';
import { renderInApp } from '../../test/render.tsx';
import { Cameras } from './Cameras.tsx';

const clock = new FakeClock(new Date('2026-10-26T23:43:00Z'));

type Camera = PrinterView['cameras'][number];

function camera(overrides: Partial<Camera> = {}): Camera {
  return {
    name: 'Whisker cam',
    enabled: true,
    service: 'mjpegstreamer',
    streamFormat: 'mjpeg',
    streamUrl: 'http://luna.local/webcam/?action=stream',
    snapshotUrl: 'http://luna.local/webcam/?action=snapshot',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    aspectRatio: null,
    ...overrides,
  };
}

function show(cameras: Camera[], refreshMs?: number, hiddenCameras: string[] = []) {
  return renderInApp(
    <Cameras printer={printer({ name: 'Luna', cameras, hiddenCameras })} refreshMs={refreshMs} />,
    { clock },
  );
}

afterEach(() => activateLocale('en'));

describe('cameras', () => {
  it('shows an MJPEG camera live, in a box of its aspect ratio', async () => {
    show([camera()]);
    const region = await screen.findByRole('region', { name: 'Camera' });
    const image = within(region).getByRole('img', { name: 'Whisker cam' });
    expect(image).toHaveAttribute('src', 'http://luna.local/webcam/?action=stream');
    expect(image.parentElement?.style.aspectRatio).toBe('4 / 3');
    expect(within(region).queryByRole('link', { name: /Open stream/ })).toBeNull();
  });

  it('turns and mirrors the picture as the printer says, and turns the box with it', async () => {
    show([camera({ rotation: 90, flipHorizontal: true, aspectRatio: 16 / 9 })]);
    const image = await screen.findByRole('img', { name: 'Whisker cam' });
    expect(image.style.transform).toContain('rotate(90deg)');
    expect(image.style.transform).toContain('scaleX(-1)');
    expect(image.parentElement?.style.aspectRatio).toBe(`1 / ${16 / 9}`);
  });

  it('shows the snapshot of a stream it cannot play, fresh every few seconds, with a link', async () => {
    show(
      [
        camera({
          name: 'Nozzle cam',
          service: 'webrtc-camerastreamer',
          streamFormat: 'other',
          streamUrl: 'http://luna.local/webcam/webrtc',
        }),
      ],
      20,
    );
    const image = await screen.findByRole('img', { name: 'Nozzle cam' });
    const first = image.getAttribute('src') ?? '';
    expect(first).toMatch(/^http:\/\/luna\.local\/webcam\/\?action=snapshot/);
    await waitFor(() => expect(image.getAttribute('src')).not.toBe(first));
    expect(image.getAttribute('src')).toMatch(/^http:\/\/luna\.local\/webcam\/\?action=snapshot/);
    expect(screen.getByRole('link', { name: /Open stream/ })).toHaveAttribute(
      'href',
      'http://luna.local/webcam/webrtc',
    );
  });

  it('says the browser cannot reach a camera instead of showing a broken picture', async () => {
    show([camera({ streamUrl: 'http://cams.local:8080/stream' })]);
    fireEvent.error(await screen.findByRole('img', { name: 'Whisker cam' }));
    expect(screen.queryByRole('img', { name: 'Whisker cam' })).toBeNull();
    expect(screen.getByText(/This browser cannot reach the camera/)).toHaveTextContent(
      'cams.local:8080',
    );
  });

  it('names each camera when there are several and leaves out disabled ones', async () => {
    show([camera(), camera({ name: 'Nozzle cam' }), camera({ name: 'Shelf cam', enabled: false })]);
    const region = await screen.findByRole('region', { name: 'Cameras' });
    expect(within(region).getByText('Nozzle cam')).toBeInTheDocument();
    expect(within(region).queryByRole('img', { name: 'Shelf cam' })).toBeNull();
    expect(within(region).getAllByRole('img')).toHaveLength(2);
  });

  it('leaves out the cameras hidden in the printer settings', async () => {
    show([camera(), camera({ name: 'Nozzle cam' })], undefined, ['Whisker cam']);
    const region = await screen.findByRole('region', { name: 'Camera' });
    expect(within(region).getByRole('img', { name: 'Nozzle cam' })).toBeInTheDocument();
    expect(within(region).queryByRole('img', { name: 'Whisker cam' })).toBeNull();
  });

  it('says where to find cameras that are all hidden', async () => {
    show([camera()], undefined, ['Whisker cam']);
    expect(
      await screen.findByText('The cameras are hidden in the printer settings.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('says so quietly when the printer lists no camera', async () => {
    show([camera({ enabled: false })]);
    expect(await screen.findByText('The printer lists no camera.')).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('says so when the printer gives no address for the picture', async () => {
    show([camera({ streamUrl: null, snapshotUrl: null })]);
    expect(
      await screen.findByText('The printer gives no address for this camera.'),
    ).toBeInTheDocument();
  });
});
