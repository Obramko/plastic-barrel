import { Launch, Maximize, Minimize, Renew, VideoOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import type { PrinterView } from '../../app/api.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Section.tsx';
import { LightControl, LightNote } from './LightControl.tsx';
import { type CameraLight, useCameraLight } from './useCameraLight.ts';
import { useInView } from './useInView.ts';
import { type StreamTimings, useMjpegStream } from './useMjpegStream.ts';
import { usePageWake } from './usePageWake.ts';

type Camera = PrinterView['cameras'][number];
type CameraAccess = PrinterView['cameraAccess'];

/** How often the snapshot of a stream the browser cannot play is loaded again. */
const SNAPSHOT_REFRESH_MS = 5000;
/** How long a snapshot may take to arrive before it is asked for again. */
const SNAPSHOT_WAIT_MS = 5000;

/** How long a camera that did not load waits before it is tried again. */
const RETRY_MS = 15_000;

/** The width-to-height ratio when the printer does not give one, as Moonraker assumes. */
const DEFAULT_ASPECT = { width: 4, height: 3 };

/** The URL with a counter in it, so the browser asks the camera again instead of its cache. */
function fresh(url: string, count: number): string {
  if (count === 0) return url;
  // A path on this server has no origin of its own; a placeholder one keeps the path as it is.
  const local = url.startsWith('/');
  try {
    const next = new URL(url, local ? 'http://server.invalid' : undefined);
    next.searchParams.set('cacheBust', String(count));
    return local ? `${next.pathname}${next.search}` : next.href;
  } catch {
    return url;
  }
}

/**
 * Where the browser loads a camera's pictures from (spec 4.9.6). Through the server they are the
 * camera proxy's paths and nothing links to the printer; with direct access they are the printer's
 * own URLs. `stream` is set only for a stream the browser can play.
 */
export function cameraSources(
  printerId: string,
  camera: Camera,
  access: CameraAccess,
): { stream: string | null; snapshot: string | null; link: string | null } {
  const playable = camera.streamFormat === 'mjpeg' ? camera.streamUrl : null;
  if (access === 'direct') {
    return {
      stream: playable,
      snapshot: camera.snapshotUrl,
      link: playable === null ? camera.streamUrl : null,
    };
  }
  const base = `/api/printers/${encodeURIComponent(printerId)}/cameras/${encodeURIComponent(camera.name)}`;
  return {
    stream: playable === null ? null : `${base}/stream`,
    snapshot: camera.snapshotUrl === null ? null : `${base}/snapshot`,
    link: null,
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * The box keeps the picture's shape before a byte arrives, turned with the picture. A turned
 * picture is sized to the box's other side, then rotated about its centre into place. `ratio` is
 * the box's width over its height.
 */
function frame(camera: Camera): { box: CSSProperties; ratio: number; image: CSSProperties } {
  const { width, height } =
    camera.aspectRatio === null ? DEFAULT_ASPECT : { width: camera.aspectRatio, height: 1 };
  const turned = camera.rotation === 90 || camera.rotation === 270;
  const ratio = width / height;
  const transform = [
    'translate(-50%, -50%)',
    `rotate(${camera.rotation}deg)`,
    camera.flipHorizontal ? 'scaleX(-1)' : '',
    camera.flipVertical ? 'scaleY(-1)' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  return {
    box: { aspectRatio: turned ? `${height} / ${width}` : `${width} / ${height}` },
    ratio: turned ? height / width : width / height,
    image: {
      width: turned ? `${ratio * 100}%` : '100%',
      height: turned ? `${100 / ratio}%` : '100%',
      transform,
    },
  };
}

/** The picture's width over its height as shown, turned or not. */
export function pictureRatio(camera: Camera): number {
  return frame(camera).ratio;
}

/** Whether the picture is a snapshot of a stream the browser cannot play, with a link to the stream. */
export function linksToStream(camera: Camera, access: CameraAccess): boolean {
  return access === 'direct' && camera.streamFormat !== 'mjpeg' && camera.streamUrl !== null;
}

/** The element the browser shows full screen, if any; jsdom and old browsers do not have the property. */
function browserFullScreenElement(): Element | null {
  return document.fullscreenElement ?? null;
}

/** Where a camera is shown full screen: by the browser itself, or by an overlay where it cannot. */
type FullScreenMode = 'off' | 'browser' | 'overlay';

/**
 * Full screen for one camera (spec 4.9.1). The browser's own full screen is used where the element
 * Fullscreen API exists; where it does not, such as Safari on an iPhone, or where the browser
 * refuses, an overlay fills the viewport instead. Esc closes either. `stage` is the element that
 * goes full screen, `opener` the button that asked for it and gets focus back.
 */
function useFullScreen(
  stage: RefObject<HTMLDivElement | null>,
  opener: RefObject<HTMLElement | null>,
) {
  const [mode, setMode] = useState<FullScreenMode>('off');

  // The browser leaves full screen by itself on Esc; follow it either way.
  useEffect(() => {
    function follow() {
      const inBrowser = browserFullScreenElement() === stage.current;
      setMode((now) => (inBrowser ? 'browser' : now === 'browser' ? 'off' : now));
    }
    document.addEventListener('fullscreenchange', follow);
    return () => document.removeEventListener('fullscreenchange', follow);
  }, [stage]);

  // The overlay gives focus back by itself; browser full screen has to be told to.
  const wasBrowser = useRef(false);
  useEffect(() => {
    if (wasBrowser.current && mode === 'off') opener.current?.focus();
    wasBrowser.current = mode === 'browser';
  }, [mode, opener]);

  // A camera that goes away while full screen must not leave the page in full screen.
  useEffect(
    () => () => {
      if (stage.current !== null && browserFullScreenElement() === stage.current) {
        void document.exitFullscreen();
      }
    },
    [stage],
  );

  const enter = useCallback(() => {
    const element = stage.current;
    if (
      element === null ||
      typeof element.requestFullscreen !== 'function' ||
      document.fullscreenEnabled === false
    ) {
      setMode('overlay');
      return;
    }
    element.requestFullscreen().catch(() => setMode('overlay'));
  }, [stage]);

  const leave = useCallback(() => {
    if (browserFullScreenElement() !== null) void document.exitFullscreen();
    else setMode('off');
  }, []);

  return { mode, enter, leave };
}

/**
 * The picture's box. Inline it has the picture's shape at the width of its column. Full screen it
 * is the whole screen, and the picture, in the same shape, is as large as fits, centred.
 */
function Stage({
  camera,
  full,
  bare = false,
  stageRef,
  onExit,
  onEnter,
  children,
}: {
  camera: Camera;
  full: boolean;
  /** Inline without its own edge, as the top of a tile. */
  bare?: boolean;
  stageRef?: RefObject<HTMLDivElement | null>;
  onExit: () => void;
  /** Inline, a tap on the picture opens it full screen, as the Full screen button does. */
  onEnter?: () => void;
  children: ReactNode;
}) {
  const tap = !full && onEnter !== undefined;
  const { box, ratio } = frame(camera);
  return (
    <div
      ref={stageRef}
      className={
        full
          ? 'relative flex size-full items-center justify-center bg-chrome [container-type:size]'
          : bare
            ? 'relative w-full overflow-hidden bg-chrome'
            : 'relative w-full overflow-hidden rounded-control border border-rule bg-chrome'
      }
      style={full ? undefined : box}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a shortcut for a pointer; the Full screen button beside the picture is the way for a keyboard and a screen reader. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above. */}
      <div
        className={
          full ? 'relative overflow-hidden' : `absolute inset-0 ${tap ? 'cursor-zoom-in' : ''}`
        }
        onClick={tap ? onEnter : undefined}
        style={
          full
            ? { ...box, width: `min(100cqw, calc(100cqh * ${ratio}))`, maxHeight: '100cqh' }
            : undefined
        }
      >
        {children}
      </div>
      {full && (
        <Button
          autoFocus
          variant="plain"
          onPress={onExit}
          className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] bg-chrome/80"
        >
          <Minimize size={16} aria-hidden="true" />
          <Trans>Exit full screen</Trans>
        </Button>
      )}
    </div>
  );
}

/** Whether the tab is shown; a hidden tab keeps no stream open (walk-through spec 7). */
export function useTabShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const follow = () => setShown(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', follow);
    return () => document.removeEventListener('visibilitychange', follow);
  }, []);
  return shown;
}

/** An image taken out of the page can go on loading a stream, so the stream is stopped by hand. */
function stopLoadingOnRemoval(image: HTMLImageElement | null) {
  if (image === null) return;
  return () => image.removeAttribute('src');
}

function Picture({
  camera,
  address,
  src,
  throughServer,
  failed,
  reconnecting = false,
  connecting = false,
  onFailed,
  onLoaded,
}: {
  camera: Camera;
  /** Where the picture comes from; null when the printer gives none. */
  address: string | null;
  /** What the image shows: the address itself, or a frame read from it; null while none came. */
  src: string | null;
  /** Whether the picture comes through the server, which then is what failed to reach the camera. */
  throughServer: boolean;
  failed: boolean;
  /** Whether the stream ended and a new one is on its way; the last frame stays meanwhile. */
  reconnecting?: boolean;
  /** Whether the first frame is on its way. */
  connecting?: boolean;
  onFailed: () => void;
  onLoaded: (src: string) => void;
}) {
  const { image } = frame(camera);
  const host = address === null ? '' : hostOf(address);
  return (
    <>
      {src !== null && (
        <img
          ref={stopLoadingOnRemoval}
          src={src}
          alt={camera.name}
          hidden={failed}
          onError={onFailed}
          onLoad={() => onLoaded(src)}
          className="absolute top-1/2 left-1/2 max-w-none object-contain"
          style={image}
        />
      )}
      {reconnecting && !failed && (
        <p
          role="status"
          className="absolute inset-x-0 bottom-0 m-0 flex items-center justify-center gap-2 bg-chrome/80 p-2 text-center"
        >
          <Renew size={16} aria-hidden="true" />
          <Trans>The stream stopped. Connecting again…</Trans>
        </p>
      )}
      {connecting && src === null && address !== null && !failed && (
        <p
          role="status"
          className="absolute inset-0 m-0 flex items-center justify-center gap-2 p-4 text-center text-muted"
        >
          <Renew size={16} aria-hidden="true" />
          <Trans>Connecting to the camera…</Trans>
        </p>
      )}
      {(address === null || failed) && (
        <p className="absolute inset-0 m-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-muted">
          <VideoOff size={20} aria-hidden="true" />
          {address === null ? (
            <Trans>The printer gives no address for this camera.</Trans>
          ) : throughServer ? (
            <Trans>The server cannot reach this camera.</Trans>
          ) : (
            <span>
              <Trans>
                This browser cannot reach the camera at {host}. Check that this device can open that
                address.
              </Trans>
            </span>
          )}
        </p>
      )}
    </>
  );
}

export interface CameraViewProps {
  camera: Camera;
  printerId: string;
  /** Whether the pictures come through the server or straight from the printer (spec 4.9.6). */
  access: CameraAccess;
  refreshMs?: number | undefined;
  /**
   * `slide` is the picture alone, as large as the walk-through screen's cell allows: the slide
   * shows the light's note and the camera's switch itself, and a hidden tab closes the stream.
   * `tile` is the picture alone at the top of a farm page tile, which is a link itself, so it has
   * no link out; it plays only while it is in the viewport and the tab is shown (12.4be).
   */
  layout?: 'section' | 'slide' | 'tile';
  /** Called with the state of the camera's light when it changes. */
  onLight?: (light: CameraLight) => void;
  /** How a stream through the server is opened again; for tests. */
  streamTimings?: StreamTimings | undefined;
}

export function CameraView({
  camera,
  printerId,
  access,
  refreshMs = SNAPSHOT_REFRESH_MS,
  layout = 'section',
  onLight,
  streamTimings,
}: CameraViewProps) {
  const { t } = useLingui();
  const sources = cameraSources(printerId, camera, access);
  const live = sources.stream !== null;
  const url = sources.stream ?? sources.snapshot;
  const tabShown = useTabShown();
  const figure = useRef<HTMLElement | null>(null);
  const inView = useInView(layout === 'tile' ? figure : null);
  // The printer page plays its cameras all along; a slide or a tile only while someone can see it.
  const playing = layout === 'section' || (tabShown && inView);
  // A stream through the server is read by the page, which then sees it end and opens it again.
  // A stream straight from the printer cannot be read across origins, so an image plays it.
  const read = live && access === 'server';
  const stream = useMjpegStream(printerId, camera.name, read && playing, streamTimings);
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);
  // The picture that has arrived or failed, by its count.
  const [settled, setSettled] = useState(-1);
  const stage = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const fullScreen = useFullScreen(stage, opener);
  // The light comes on while the camera is in view, and goes off when nobody looks.
  const light = useCameraLight(printerId, camera.name, figure, { lazy: layout === 'tile' });

  const { state: lightState, note: lightNote, reason: lightReason } = light;
  const report = useRef(onLight);
  report.current = onLight;
  useEffect(() => {
    report.current?.({ state: lightState, note: lightNote, reason: lightReason });
  }, [lightState, lightNote, lightReason]);

  // Back from a time away (a hidden tab, sleep, the network gone) an image loads its picture
  // afresh: a stream it plays may have died without an event, leaving the picture black.
  const reloads = url !== null && !read;
  usePageWake((kind) => {
    if (reloads && kind === 'returned') setCount((n) => n + 1);
  });

  // A snapshot is loaded again a while after the last one settled, since asking sooner would drop a
  // picture still on its way; one that never arrives is given up. A stream the image plays is loaded
  // again only after it failed.
  const ticking = playing && url !== null && !read && (!live || failed);
  useEffect(() => {
    if (!ticking) return;
    const snapshotMs = settled === count ? refreshMs : Math.max(refreshMs, SNAPSHOT_WAIT_MS);
    const timer = setTimeout(() => setCount((n) => n + 1), live ? RETRY_MS : snapshotMs);
    return () => clearTimeout(timer);
  }, [ticking, live, refreshMs, count, settled]);

  const name = camera.name;
  const openStream = sources.link;
  const overlay = fullScreen.mode === 'overlay';
  const picture = read ? (
    <Picture
      camera={camera}
      address={url}
      src={stream.frame}
      throughServer
      failed={stream.state === 'unreachable'}
      reconnecting={stream.state === 'reconnecting'}
      connecting={stream.state === 'connecting'}
      onFailed={() => {}}
      onLoaded={stream.shown}
    />
  ) : (
    <Picture
      camera={camera}
      address={url}
      src={url === null ? null : fresh(url, count)}
      throughServer={access === 'server'}
      failed={failed}
      onFailed={() => {
        setFailed(true);
        setSettled(count);
      }}
      onLoaded={() => {
        setFailed(false);
        setSettled(count);
      }}
    />
  );

  const streamLink = openStream !== null && (
    <a
      href={openStream}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-h-11 items-center gap-1"
    >
      <Trans>Open stream</Trans>
      <Launch size={12} aria-hidden="true" />
    </a>
  );

  if (layout === 'slide' || layout === 'tile') {
    return (
      <figure ref={figure} className="m-0 flex min-w-0 flex-col gap-2">
        <Stage camera={camera} full={false} bare={layout === 'tile'} onExit={fullScreen.leave}>
          {playing ? picture : null}
        </Stage>
        {layout === 'slide' && streamLink}
      </figure>
    );
  }

  return (
    <figure ref={figure} className="m-0 flex min-w-0 flex-col gap-2">
      {/* The overlay shows the picture instead of this box, so the camera is asked only once. */}
      <Stage
        camera={camera}
        full={fullScreen.mode === 'browser'}
        stageRef={stage}
        onExit={fullScreen.leave}
        {...(url === null ? {} : { onEnter: fullScreen.enter })}
      >
        {overlay ? null : picture}
      </Stage>
      <ModalOverlay
        isOpen={overlay}
        isDismissable
        onOpenChange={(open) => {
          if (!open) fullScreen.leave();
        }}
        className="fixed inset-0 z-30 bg-chrome"
      >
        <Modal className="size-full">
          <Dialog aria-label={name} className="size-full outline-none">
            <Stage camera={camera} full onExit={fullScreen.leave}>
              {picture}
            </Stage>
          </Dialog>
        </Modal>
      </ModalOverlay>
      <figcaption className="flex min-h-11 flex-wrap items-center justify-between gap-x-4">
        <span className="font-medium">{name}</span>
        <span className="flex flex-wrap items-center gap-x-4">
          {streamLink}
          <LightControl printerId={printerId} camera={camera.name} />
          {url !== null && (
            <Button
              ref={opener}
              variant="quiet"
              onPress={fullScreen.enter}
              aria-label={t`Full screen: ${name}`}
            >
              <Maximize size={16} aria-hidden="true" />
              <Trans>Full screen</Trans>
            </Button>
          )}
        </span>
        <LightNote light={light} />
      </figcaption>
    </figure>
  );
}

/** The printer's enabled cameras, and those of them not hidden in the printer settings. */
export function shownCameras(printer: PrinterView): { listed: Camera[]; shown: Camera[] } {
  const listed = printer.cameras.filter((camera) => camera.enabled);
  return {
    listed,
    shown: listed.filter((camera) => !printer.hiddenCameras.includes(camera.name)),
  };
}

export interface CamerasProps {
  printer: PrinterView;
  /** How often a snapshot is loaded again, in milliseconds; for tests. */
  refreshMs?: number | undefined;
  /** One camera without a heading, as beside a dialog's choices. */
  compact?: boolean;
  /** How a stream through the server is opened again; for tests. */
  streamTimings?: StreamTimings | undefined;
}

/**
 * The printer's cameras, loaded through the server or straight from the printer as its camera
 * access says (spec 4.9.1, 4.9.6). An MJPEG
 * stream plays live; any other stream shows its snapshot, refreshed, with a link to the stream.
 * Each camera can go full screen. Disabled cameras and those hidden in the printer settings are
 * left out.
 */
export function Cameras({
  printer,
  refreshMs = SNAPSHOT_REFRESH_MS,
  compact = false,
  streamTimings,
}: CamerasProps) {
  const { t } = useLingui();
  const { listed, shown } = shownCameras(printer);
  if (shown.length === 0) {
    return (
      <p className="m-0 flex min-h-11 items-center gap-2 border-rule border-t pt-4 text-muted">
        <VideoOff size={16} aria-hidden="true" />
        {listed.length === 0 ? (
          <Trans>The printer lists no camera.</Trans>
        ) : (
          <Trans>The cameras are hidden in the printer settings.</Trans>
        )}
      </p>
    );
  }
  const [first] = shown;
  if (compact && first !== undefined) {
    return (
      <CameraView
        camera={first}
        printerId={printer.id}
        access={printer.cameraAccess}
        refreshMs={refreshMs}
        streamTimings={streamTimings}
      />
    );
  }
  return (
    <Section title={shown.length === 1 ? t`Camera` : t`Cameras`}>
      {/* Two side by side only where the section has room for two, so a narrow column, such as a
          kiosk's, shows its camera at full width. */}
      <div className="@container">
        <div className="grid items-start gap-6 @3xl:grid-cols-2">
          {shown.map((camera) => (
            <CameraView
              key={camera.name}
              camera={camera}
              printerId={printer.id}
              access={printer.cameraAccess}
              refreshMs={refreshMs}
              streamTimings={streamTimings}
            />
          ))}
        </div>
      </div>
    </Section>
  );
}
