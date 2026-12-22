import { FakeClock } from '@plastic-barrel/core';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrinterView } from '../../app/api.ts';
import { activateLocale } from '../../i18n/i18n.ts';
import { fakeFetch, me, printer } from '../../test/fixtures.ts';
import { FakeObserver } from '../../test/intersection.ts';
import { renderInApp } from '../../test/render.tsx';
import { Cameras, CameraView } from './Cameras.tsx';
import type { CameraLight } from './useCameraLight.ts';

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

function show(
  cameras: Camera[],
  refreshMs?: number,
  hiddenCameras: string[] = [],
  cameraAccess: PrinterView['cameraAccess'] = 'direct',
) {
  return renderInApp(
    <Cameras
      printer={printer({ name: 'Luna', cameras, hiddenCameras, cameraAccess })}
      refreshMs={refreshMs}
    />,
    { clock },
  );
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

afterEach(() => {
  activateLocale('en');
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
  Reflect.deleteProperty(document, 'exitFullscreen');
  Reflect.deleteProperty(document, 'fullscreenElement');
  Reflect.deleteProperty(document, 'fullscreenEnabled');
});

/** A browser with the element Fullscreen API: the element goes full screen when asked. */
function withFullscreenApi() {
  let current: Element | null = null;
  const change = () => act(() => void document.dispatchEvent(new Event('fullscreenchange')));
  const requestFullscreen = vi.fn(function (this: Element) {
    current = this;
    change();
    return Promise.resolve();
  });
  const exitFullscreen = vi.fn(() => {
    current = null;
    change();
    return Promise.resolve();
  });
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
    configurable: true,
    value: requestFullscreen,
  });
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen });
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
  Object.defineProperty(document, 'fullscreenElement', {
    configurable: true,
    get: () => current,
  });
  return {
    requestFullscreen,
    exitFullscreen,
    /** What Esc does: the browser leaves full screen by itself. */
    pressEsc() {
      current = null;
      change();
    },
  };
}

describe('cameras', () => {
  it('shows an MJPEG camera live, in a box of its aspect ratio', async () => {
    show([camera()]);
    const region = await screen.findByRole('region', { name: 'Camera' });
    const image = within(region).getByRole('img', { name: 'Whisker cam' });
    expect(image).toHaveAttribute('src', 'http://luna.local/webcam/?action=stream');
    expect(image.parentElement?.parentElement?.style.aspectRatio).toBe('4 / 3');
    expect(within(region).queryByRole('link', { name: /Open stream/ })).toBeNull();
  });

  it('turns and mirrors the picture as the printer says, and turns the box with it', async () => {
    show([camera({ rotation: 90, flipHorizontal: true, aspectRatio: 16 / 9 })]);
    const image = await screen.findByRole('img', { name: 'Whisker cam' });
    expect(image.style.transform).toContain('rotate(90deg)');
    expect(image.style.transform).toContain('scaleX(-1)');
    expect(image.parentElement?.parentElement?.style.aspectRatio).toBe(`1 / ${16 / 9}`);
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
    fireEvent.load(image);
    await waitFor(() => expect(image.getAttribute('src')).not.toBe(first));
    expect(image.getAttribute('src')).toMatch(/^http:\/\/luna\.local\/webcam\/\?action=snapshot/);
    expect(screen.getByRole('link', { name: /Open stream/ })).toHaveAttribute(
      'href',
      'http://luna.local/webcam/webrtc',
    );
  });

  describe('through the server', () => {
    const base = '/api/printers/00000000-0000-4000-8000-000000000001/cameras';

    /** Every frame the page shows, by the object URL it made for it. */
    function framesShown() {
      const frames = new Map<string, Blob>();
      vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
        const url = `blob:frame-${frames.size + 1}`;
        frames.set(url, blob as Blob);
        return url;
      });
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      return {
        async of(image: HTMLElement): Promise<string> {
          const blob = frames.get(image.getAttribute('src') ?? '');
          return blob === undefined ? '' : blob.text();
        },
      };
    }

    interface Feed {
      send(frame: string): void;
      end(): void;
    }

    /**
     * A server whose camera streams answer in turn from `answers`: a number is an error status,
     * `stream` an open stream the test feeds. Streams beyond the list wait forever.
     */
    function cameraServer(answers: (number | 'stream')[]) {
      const feeds: Feed[] = [];
      const streams: string[] = [];
      const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(input, init);
        const path = new URL(request.url).pathname;
        if (!path.endsWith('/stream')) return new Response(null, { status: 404 });
        streams.push(path);
        const answer = answers[streams.length - 1] ?? 'stream';
        if (typeof answer === 'number') {
          return new Response(JSON.stringify({ code: 'camera_unreachable', message: 'No' }), {
            status: answer,
            headers: { 'content-type': 'application/json' },
          });
        }
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            feeds.push({
              send: (frame) =>
                controller.enqueue(
                  encoder.encode(
                    `--pbframe\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n${frame}\r\n`,
                  ),
                ),
              end: () => controller.close(),
            });
            request.signal.addEventListener('abort', () => controller.error(request.signal.reason));
          },
        });
        return new Response(body, {
          headers: { 'content-type': 'multipart/x-mixed-replace; boundary=pbframe' },
        });
      };
      return {
        fetch,
        streams,
        /** The feed of the `n`th stream (from 1), once the page opened it. */
        async feed(n: number): Promise<Feed> {
          await waitFor(() => expect(feeds.length).toBeGreaterThanOrEqual(n));
          return feeds[n - 1] as Feed;
        },
      };
    }

    const quick = { reconnectMs: 10, retryMs: 30, stallMs: 5000, wakeMs: 5000 };

    function watch(fetch: typeof globalThis.fetch, timings = quick) {
      return renderInApp(
        <Cameras
          printer={printer({ name: 'Luna', cameras: [camera()], cameraAccess: 'server' })}
          streamTimings={timings}
        />,
        { clock, fetch },
      );
    }

    it('loads the stream from the server, never from the printer', async () => {
      const frames = framesShown();
      const server = cameraServer(['stream']);
      renderInApp(
        <Cameras
          printer={printer({
            name: 'Luna',
            cameras: [camera({ name: 'Whisker cam/2' })],
            cameraAccess: 'server',
          })}
        />,
        { clock, fetch: server.fetch },
      );
      (await server.feed(1)).send('kitten');
      const image = await screen.findByRole('img', { name: 'Whisker cam/2' });
      await waitFor(async () => expect(await frames.of(image)).toBe('kitten'));
      expect(server.streams).toEqual([`${base}/Whisker%20cam%2F2/stream`]);
    });

    it('connects again by itself when the stream ends, and says so meanwhile', async () => {
      const frames = framesShown();
      const server = cameraServer(['stream', 'stream']);
      watch(server.fetch, { ...quick, reconnectMs: 200 });
      const first = await server.feed(1);
      first.send('kitten');
      const image = await screen.findByRole('img', { name: 'Whisker cam' });
      await waitFor(async () => expect(await frames.of(image)).toBe('kitten'));
      first.end();
      expect(await screen.findByText('The stream stopped. Connecting again…')).toBeInTheDocument();
      (await server.feed(2)).send('pounce');
      await waitFor(async () =>
        expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('pounce'),
      );
      expect(screen.queryByText('The stream stopped. Connecting again…')).toBeNull();
    });

    it('connects again when the stream goes quiet', async () => {
      const frames = framesShown();
      const server = cameraServer(['stream', 'stream']);
      watch(server.fetch, { ...quick, stallMs: 50 });
      (await server.feed(1)).send('kitten');
      (await server.feed(2)).send('pounce');
      await waitFor(async () =>
        expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('pounce'),
      );
    });

    it('says it is connecting before the first frame, instead of a black box', async () => {
      framesShown();
      const server = cameraServer(['stream']);
      watch(server.fetch);
      await server.feed(1);
      expect(screen.getByText('Connecting to the camera…')).toHaveAttribute('role', 'status');
    });

    it('connects again when the page comes back and the stream stays quiet, keeping the last frame', async () => {
      const frames = framesShown();
      const server = cameraServer(['stream', 'stream']);
      watch(server.fetch, { ...quick, stallMs: 60_000, wakeMs: 50 });
      (await server.feed(1)).send('kitten');
      const image = await screen.findByRole('img', { name: 'Whisker cam' });
      await waitFor(async () => expect(await frames.of(image)).toBe('kitten'));
      setVisibility('hidden');
      setVisibility('visible');
      const second = await server.feed(2);
      expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('kitten');
      expect(screen.getByText('The stream stopped. Connecting again…')).toBeInTheDocument();
      second.send('pounce');
      await waitFor(async () =>
        expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('pounce'),
      );
    });

    it('keeps a stream that goes on after the page comes back', async () => {
      framesShown();
      const server = cameraServer(['stream', 'stream']);
      watch(server.fetch, { ...quick, stallMs: 60_000, wakeMs: 100 });
      const first = await server.feed(1);
      first.send('kitten');
      await screen.findByRole('img', { name: 'Whisker cam' });
      act(() => void window.dispatchEvent(new Event('focus')));
      first.send('pounce');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(server.streams).toHaveLength(1);
    });

    it('asks again at once when the network comes back after the server could not reach the camera', async () => {
      const frames = framesShown();
      const server = cameraServer([502, 'stream']);
      watch(server.fetch, { ...quick, retryMs: 60_000 });
      expect(await screen.findByText('The server cannot reach this camera.')).toBeInTheDocument();
      act(() => void window.dispatchEvent(new Event('online')));
      (await server.feed(1)).send('kitten');
      await waitFor(async () =>
        expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('kitten'),
      );
    });

    it('keeps the last frame on a slide while the stream opens again after a hidden tab', async () => {
      const frames = framesShown();
      const server = cameraServer(['stream', 'stream']);
      renderInApp(
        <CameraView
          camera={camera()}
          printerId="00000000-0000-4000-8000-000000000001"
          access="server"
          layout="slide"
          streamTimings={quick}
        />,
        { clock, fetch: server.fetch },
      );
      (await server.feed(1)).send('kitten');
      const image = await screen.findByRole('img', { name: 'Whisker cam' });
      await waitFor(async () => expect(await frames.of(image)).toBe('kitten'));
      setVisibility('hidden');
      expect(screen.queryByRole('img', { name: 'Whisker cam' })).toBeNull();
      setVisibility('visible');
      await server.feed(2);
      expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('kitten');
      expect(screen.getByText('The stream stopped. Connecting again…')).toBeInTheDocument();
    });

    it('says the server cannot reach a camera, and shows it once it can', async () => {
      const frames = framesShown();
      const server = cameraServer([502, 'stream']);
      watch(server.fetch);
      expect(await screen.findByText('The server cannot reach this camera.')).toBeInTheDocument();
      (await server.feed(1)).send('kitten');
      await waitFor(async () =>
        expect(await frames.of(screen.getByRole('img', { name: 'Whisker cam' }))).toBe('kitten'),
      );
      expect(screen.queryByText('The server cannot reach this camera.')).toBeNull();
    });

    it('says the server cannot reach a camera whose stream ends and does not come back', async () => {
      framesShown();
      const server = cameraServer(['stream', 502]);
      watch(server.fetch, { ...quick, retryMs: 60_000 });
      const first = await server.feed(1);
      first.send('kitten');
      await screen.findByRole('img', { name: 'Whisker cam' });
      first.end();
      expect(await screen.findByText('The server cannot reach this camera.')).toBeInTheDocument();
      expect(screen.queryByRole('img', { name: 'Whisker cam' })).toBeNull();
    });

    it('closes the stream when the camera goes away', async () => {
      framesShown();
      const server = cameraServer(['stream']);
      const { unmount } = watch(server.fetch);
      await server.feed(1);
      unmount();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(server.streams).toHaveLength(1);
    });

    it('shows the snapshot of a stream it cannot play without a link to the printer', async () => {
      show(
        [camera({ streamFormat: 'other', streamUrl: 'http://luna.local/webcam/webrtc' })],
        20,
        [],
        'server',
      );
      const image = await screen.findByRole('img', { name: 'Whisker cam' });
      expect(image).toHaveAttribute('src', `${base}/Whisker%20cam/snapshot`);
      fireEvent.load(image);
      await waitFor(() =>
        expect(image.getAttribute('src')).toMatch(/\/Whisker%20cam\/snapshot\?cacheBust=\d+$/),
      );
      expect(screen.queryByRole('link', { name: /Open stream/ })).toBeNull();
    });

    it('says the server cannot reach a camera whose snapshot fails', async () => {
      show(
        [camera({ streamFormat: 'other', streamUrl: 'http://luna.local/webcam/webrtc' })],
        undefined,
        [],
        'server',
      );
      fireEvent.error(await screen.findByRole('img', { name: 'Whisker cam' }));
      expect(screen.getByText('The server cannot reach this camera.')).toBeInTheDocument();
    });
  });

  it('loads a stream straight from the printer again when the page comes back', async () => {
    show([camera()]);
    const first = (await screen.findByRole('img', { name: 'Whisker cam' })).getAttribute('src');
    setVisibility('hidden');
    setVisibility('visible');
    const again = screen.getByRole('img', { name: 'Whisker cam' }).getAttribute('src');
    expect(again).not.toBe(first);
    act(() => void window.dispatchEvent(new Event('online')));
    expect(screen.getByRole('img', { name: 'Whisker cam' }).getAttribute('src')).not.toBe(again);
  });

  it('leaves a stream straight from the printer alone when the window only gets focus', async () => {
    show([camera()]);
    const first = (await screen.findByRole('img', { name: 'Whisker cam' })).getAttribute('src');
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(screen.getByRole('img', { name: 'Whisker cam' }).getAttribute('src')).toBe(first);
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

  describe('full screen', () => {
    it('opens the stream of that camera full screen and leaves it on request', async () => {
      const api = withFullscreenApi();
      const user = userEvent.setup();
      show([camera(), camera({ name: 'Nozzle cam' })]);
      await user.click(await screen.findByRole('button', { name: 'Full screen: Nozzle cam' }));

      expect(api.requestFullscreen).toHaveBeenCalledTimes(1);
      const stage = api.requestFullscreen.mock.contexts[0] as HTMLElement;
      expect(within(stage).getByRole('img', { name: 'Nozzle cam' })).toBeInTheDocument();
      expect(within(stage).queryByRole('img', { name: 'Whisker cam' })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();

      const exit = await within(stage).findByRole('button', { name: 'Exit full screen' });
      await waitFor(() => expect(exit).toHaveFocus());
      await user.click(exit);
      expect(api.exitFullscreen).toHaveBeenCalledTimes(1);
      expect(within(stage).queryByRole('button', { name: 'Exit full screen' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Full screen: Nozzle cam' })).toHaveFocus();
    });

    it('keeps the stream in one element, with its rotation, while it goes full screen', async () => {
      const api = withFullscreenApi();
      show([camera({ rotation: 90, flipVertical: true, aspectRatio: 16 / 9 })]);
      const image = await screen.findByRole('img', { name: 'Whisker cam' });
      fireEvent.click(screen.getByRole('button', { name: 'Full screen: Whisker cam' }));
      await waitFor(() => expect(api.requestFullscreen).toHaveBeenCalled());
      expect(screen.getByRole('img', { name: 'Whisker cam' })).toBe(image);
      expect(image.style.transform).toContain('rotate(90deg)');
      expect(image.style.transform).toContain('scaleY(-1)');
    });

    it('opens full screen when someone taps the picture itself', async () => {
      const api = withFullscreenApi();
      const user = userEvent.setup();
      show([camera(), camera({ name: 'Nozzle cam' })]);
      await user.click(await screen.findByRole('img', { name: 'Nozzle cam' }));
      expect(api.requestFullscreen).toHaveBeenCalledTimes(1);
      const stage = api.requestFullscreen.mock.contexts[0] as HTMLElement;
      expect(within(stage).getByRole('img', { name: 'Nozzle cam' })).toBeInTheDocument();
      // Full screen, a tap on the picture does nothing more; the button leaves.
      await user.click(within(stage).getByRole('img', { name: 'Nozzle cam' }));
      expect(api.requestFullscreen).toHaveBeenCalledTimes(1);
    });

    it('gives focus back to the button when Esc ends full screen', async () => {
      const api = withFullscreenApi();
      const user = userEvent.setup();
      show([camera()]);
      const button = await screen.findByRole('button', { name: 'Full screen: Whisker cam' });
      await user.click(button);
      await screen.findByRole('button', { name: 'Exit full screen' });
      api.pressEsc();
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Exit full screen' })).toBeNull(),
      );
      expect(button).toHaveFocus();
      expect(api.exitFullscreen).not.toHaveBeenCalled();
    });

    it('opens an overlay that fills the viewport where the browser has no Fullscreen API', async () => {
      const user = userEvent.setup();
      show([camera({ rotation: 180 })]);
      const button = await screen.findByRole('button', { name: 'Full screen: Whisker cam' });
      await user.click(button);

      const dialog = await screen.findByRole('dialog', { name: 'Whisker cam' });
      const image = within(dialog).getByRole('img', { name: 'Whisker cam' });
      expect(image).toHaveAttribute('src', 'http://luna.local/webcam/?action=stream');
      expect(image.style.transform).toContain('rotate(180deg)');
      // One connection to the camera, not two.
      expect(screen.getAllByRole('img', { name: 'Whisker cam', hidden: true })).toHaveLength(1);

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // React Aria gives focus back a frame after the dialog is gone.
      await waitFor(() => expect(button).toHaveFocus());
      expect(screen.getByRole('img', { name: 'Whisker cam' })).toBeInTheDocument();
    });

    it('closes the overlay with its button and returns focus', async () => {
      const user = userEvent.setup();
      show([camera()]);
      const button = await screen.findByRole('button', { name: 'Full screen: Whisker cam' });
      await user.click(button);
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Exit full screen' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // React Aria gives focus back a frame after the dialog is gone.
      await waitFor(() => expect(button).toHaveFocus());
    });

    it('falls back to the overlay when the browser refuses full screen', async () => {
      const api = withFullscreenApi();
      api.requestFullscreen.mockImplementation(() => Promise.reject(new TypeError('denied')));
      const user = userEvent.setup();
      show([camera()]);
      await user.click(await screen.findByRole('button', { name: 'Full screen: Whisker cam' }));
      expect(await screen.findByRole('dialog', { name: 'Whisker cam' })).toBeInTheDocument();
    });

    it('offers no full screen for a camera without an address', async () => {
      show([camera({ streamUrl: null, snapshotUrl: null })]);
      await screen.findByText('The printer gives no address for this camera.');
      expect(screen.queryByRole('button', { name: /Full screen/ })).toBeNull();
    });

    it('speaks Ukrainian', async () => {
      activateLocale('uk');
      show([camera()]);
      expect(
        await screen.findByRole('button', { name: 'На весь екран: Whisker cam' }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'На весь екран: Whisker cam' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('button', { name: 'Вийти з повного екрана' }),
      ).toBeInTheDocument();
    });
  });
});

describe('a camera on a slide', () => {
  const PRINTER = '00000000-0000-4000-8000-000000000001';

  function slide(fetch?: typeof globalThis.fetch, onLight?: (light: CameraLight) => void) {
    return renderInApp(
      <CameraView
        camera={camera({ name: 'Frame' })}
        printerId={PRINTER}
        access="direct"
        refreshMs={5000}
        layout="slide"
        {...(onLight === undefined ? {} : { onLight })}
      />,
      { clock, ...(fetch === undefined ? {} : { fetch }) },
    );
  }

  it('shows the picture without the light control or its own full-screen button', async () => {
    slide();
    expect(await screen.findByRole('img', { name: 'Frame' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Full screen/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /light/i })).toBeNull();
    expect(screen.queryByText('Frame')).toBeNull();
  });

  it('reports the light’s state to the slide', async () => {
    const onLight = vi.fn();
    const fetch = fakeFetch((_, path) => {
      if (path === '/api/auth/me') return { status: 200, body: me() };
      if (path === `/api/printers/${PRINTER}/lights`) {
        return {
          status: 200,
          body: [
            {
              id: 'frame',
              name: 'Frame',
              kind: 'klipper_led',
              shared: false,
              printerIds: [PRINTER],
              cameras: [],
              mode: 'on',
              level: null,
              on: true,
              health: 'ok',
              reason: null,
              note: null,
              supportsBrightness: true,
              supportsColour: true,
            },
          ],
        };
      }
      return { status: 404 };
    });
    slide(fetch, onLight);
    await waitFor(() =>
      expect(onLight).toHaveBeenLastCalledWith({
        state: 'manual',
        note: 'Light switched on by hand',
        reason: null,
      }),
    );
  });

  it('closes the stream while the tab is hidden and opens it again when it shows', async () => {
    slide();
    const first = (await screen.findByRole('img', { name: 'Frame' })).getAttribute('src');
    setVisibility('hidden');
    expect(screen.queryByRole('img', { name: 'Frame' })).toBeNull();
    setVisibility('visible');
    const again = await screen.findByRole('img', { name: 'Frame' });
    expect(again.getAttribute('src')).not.toBe(first);
  });

  it('tells the browser to stop loading when the picture goes away', async () => {
    const { unmount } = slide();
    const image = await screen.findByRole('img', { name: 'Frame' });
    unmount();
    expect(image.getAttribute('src')).toBeNull();
  });
});

describe('a camera on a tile', () => {
  const PRINTER = '00000000-0000-4000-8000-000000000001';

  function tile(overrides: Partial<Camera> = {}, access: PrinterView['cameraAccess'] = 'direct') {
    return renderInApp(
      <CameraView
        camera={camera({ name: 'Frame', ...overrides })}
        printerId={PRINTER}
        access={access}
        refreshMs={5000}
        layout="tile"
      />,
      { clock },
    );
  }

  afterEach(() => {
    FakeObserver.all = [];
    vi.unstubAllGlobals();
  });

  it('opens the stream only while the picture is in the viewport', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    tile();
    await screen.findByRole('figure');
    expect(screen.queryByRole('img', { name: 'Frame' })).toBeNull();
    FakeObserver.show(true);
    const image = await screen.findByRole('img', { name: 'Frame' });
    expect(image).toHaveAttribute('src', 'http://luna.local/webcam/?action=stream');
    FakeObserver.show(false);
    expect(screen.queryByRole('img', { name: 'Frame' })).toBeNull();
    expect(image.getAttribute('src')).toBeNull();
  });

  it('reads no stream through the server while the picture is out of view', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    const fetch = vi.fn((_: RequestInfo | URL) => new Promise<Response>(() => {}));
    renderInApp(
      <CameraView
        camera={camera({ name: 'Frame' })}
        printerId={PRINTER}
        access="server"
        layout="tile"
      />,
      { clock, fetch },
    );
    await screen.findByRole('figure');
    const streams = () =>
      fetch.mock.calls.filter(([input]) =>
        (input instanceof Request ? input.url : String(input)).endsWith('/stream'),
      ).length;
    expect(streams()).toBe(0);
    FakeObserver.show(true);
    await waitFor(() => expect(streams()).toBe(1));
  });

  it('shows the picture alone, without controls or a link out of the tile', async () => {
    tile({ streamFormat: 'other', streamUrl: 'http://luna.local/webrtc' });
    expect(await screen.findByRole('img', { name: 'Frame' })).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('Frame')).toBeNull();
  });
});
