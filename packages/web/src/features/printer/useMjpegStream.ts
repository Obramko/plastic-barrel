import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../../app/api.ts';
import { boundaryOf, MjpegSplitter } from './mjpeg.ts';

/** The largest frame the page takes, as the server's camera proxy (spec 4.9.6). */
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** How many frames may wait to be shown before the oldest is let go. */
const MAX_WAITING_FRAMES = 8;

export interface StreamTimings {
  /** How long after a stream ended the next one opens. */
  reconnectMs: number;
  /** How long the page waits before it asks again after the server gave no stream. */
  retryMs: number;
  /** How long a stream may go without a frame before it counts as ended. */
  stallMs: number;
}

export const STREAM_TIMINGS: StreamTimings = {
  reconnectMs: 1000,
  retryMs: 15_000,
  stallMs: 20_000,
};

/**
 * `connecting`: no frame yet. `live`: frames come. `reconnecting`: the stream ended and the page
 * asks for a new one, showing the last frame meanwhile. `unreachable`: the server gave no stream;
 * the page asks again every `retryMs`.
 */
export type StreamState = 'connecting' | 'live' | 'reconnecting' | 'unreachable';

export interface MjpegStream {
  /** An object URL of the latest frame; null before the first one. */
  frame: string | null;
  state: StreamState;
  /** Called once the picture shows `frame`, so the frames before it can be let go. */
  shown(frame: string): void;
}

/**
 * A camera's MJPEG stream through the server's camera proxy, read frame by frame. A browser that
 * shows such a stream in an image element gives no sign when the stream ends or goes quiet: the
 * picture just stops. Reading it here, the page sees that and opens the stream again by itself.
 */
export function useMjpegStream(
  printerId: string,
  camera: string,
  enabled: boolean,
  timings: StreamTimings = STREAM_TIMINGS,
): MjpegStream {
  const api = useApi();
  const [frame, setFrame] = useState<string | null>(null);
  const [state, setState] = useState<StreamState>('connecting');
  const made = useRef<string[]>([]);
  const { reconnectMs, retryMs, stallMs } = timings;

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let controller = new AbortController();
    let pause: ReturnType<typeof setTimeout> | undefined;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        pause = setTimeout(resolve, ms);
      });

    function show(bytes: Uint8Array<ArrayBuffer>) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      made.current.push(url);
      if (made.current.length > MAX_WAITING_FRAMES) {
        URL.revokeObjectURL(made.current.shift() as string);
      }
      setFrame(url);
      setState('live');
    }

    /** Reads one stream until it ends, breaks or goes quiet; answers whether a frame came. */
    async function read(): Promise<boolean> {
      controller = new AbortController();
      const current = controller;
      let quiet = setTimeout(() => current.abort(), stallMs);
      let framed = false;
      try {
        const { data, response } = await api.GET('/api/printers/{id}/cameras/{name}/stream', {
          params: { path: { id: printerId, name: camera } },
          parseAs: 'stream',
          signal: current.signal,
        });
        const boundary = boundaryOf(response.headers.get('content-type'));
        if (!response.ok || !data || boundary === null) return false;
        const splitter = new MjpegSplitter(boundary, MAX_FRAME_BYTES);
        const reader = data.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done || stopped) break;
          for (const part of splitter.push(value)) {
            framed = true;
            clearTimeout(quiet);
            quiet = setTimeout(() => current.abort(), stallMs);
            show(part);
          }
        }
      } catch {
        // Ended by the network, the server, a broken frame or the quiet timer: asked again below.
      } finally {
        clearTimeout(quiet);
        current.abort();
      }
      return framed;
    }

    void (async () => {
      while (!stopped) {
        const framed = await read();
        if (stopped) return;
        setState(framed ? 'reconnecting' : 'unreachable');
        await sleep(framed ? reconnectMs : retryMs);
      }
    })();

    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(pause);
      for (const url of made.current) URL.revokeObjectURL(url);
      made.current = [];
      setFrame(null);
      setState('connecting');
    };
  }, [api, printerId, camera, enabled, reconnectMs, retryMs, stallMs]);

  const shown = useCallback((url: string) => {
    const at = made.current.indexOf(url);
    if (at <= 0) return;
    for (const old of made.current.splice(0, at)) URL.revokeObjectURL(old);
  }, []);

  return { frame, state, shown };
}
