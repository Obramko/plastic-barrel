import { Launch, VideoOff } from '@carbon/icons-react';
import { Trans, useLingui } from '@lingui/react/macro';
import { type CSSProperties, useEffect, useState } from 'react';
import type { PrinterView } from '../../app/api.ts';
import { Section } from '../../ui/Section.tsx';

type Camera = PrinterView['cameras'][number];

/** How often the snapshot of a stream the browser cannot play is loaded again. */
const SNAPSHOT_REFRESH_MS = 5000;

/** How long a camera that did not load waits before it is tried again. */
const RETRY_MS = 15_000;

/** The width-to-height ratio when the printer does not give one, as Moonraker assumes. */
const DEFAULT_ASPECT = { width: 4, height: 3 };

/** The URL with a counter in it, so the browser asks the camera again instead of its cache. */
function fresh(url: string, count: number): string {
  if (count === 0) return url;
  try {
    const next = new URL(url);
    next.searchParams.set('cacheBust', String(count));
    return next.href;
  } catch {
    return url;
  }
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
 * picture is sized to the box's other side, then rotated about its centre into place.
 */
function frame(camera: Camera): { box: CSSProperties; image: CSSProperties } {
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
    image: {
      width: turned ? `${ratio * 100}%` : '100%',
      height: turned ? `${100 / ratio}%` : '100%',
      transform,
    },
  };
}

function CameraView({ camera, refreshMs }: { camera: Camera; refreshMs: number }) {
  const live = camera.streamFormat === 'mjpeg' && camera.streamUrl !== null;
  const url = live ? camera.streamUrl : camera.snapshotUrl;
  const [count, setCount] = useState(0);
  const [failed, setFailed] = useState(false);

  // A snapshot is loaded again every few seconds; a live stream only after it failed.
  const ticking = url !== null && (!live || failed);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setCount((n) => n + 1), live ? RETRY_MS : refreshMs);
    return () => clearInterval(timer);
  }, [ticking, live, refreshMs]);

  const { box, image } = frame(camera);
  const name = camera.name;
  const openStream = !live && camera.streamUrl !== null ? camera.streamUrl : null;
  const host = url === null ? '' : hostOf(url);

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2">
      <div
        className="relative w-full overflow-hidden rounded-control border border-rule bg-chrome"
        style={box}
      >
        {url !== null && (
          <img
            src={fresh(url, count)}
            alt={name}
            hidden={failed}
            onError={() => setFailed(true)}
            onLoad={() => setFailed(false)}
            className="absolute top-1/2 left-1/2 max-w-none object-contain"
            style={image}
          />
        )}
        {(url === null || failed) && (
          <p className="absolute inset-0 m-0 flex flex-col items-center justify-center gap-2 p-4 text-center text-muted">
            <VideoOff size={20} aria-hidden="true" />
            {url === null ? (
              <Trans>The printer gives no address for this camera.</Trans>
            ) : (
              <span>
                <Trans>
                  This browser cannot reach the camera at {host}. Check that this device can open
                  that address.
                </Trans>
              </span>
            )}
          </p>
        )}
      </div>
      <figcaption className="flex min-h-11 flex-wrap items-center justify-between gap-x-4">
        <span className="font-medium">{name}</span>
        {openStream !== null && (
          <a
            href={openStream}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-1"
          >
            <Trans>Open stream</Trans>
            <Launch size={12} aria-hidden="true" />
          </a>
        )}
      </figcaption>
    </figure>
  );
}

export interface CamerasProps {
  printer: PrinterView;
  /** How often a snapshot is loaded again, in milliseconds; for tests. */
  refreshMs?: number | undefined;
}

/**
 * The printer's cameras, loaded by the browser straight from the printer (spec 4.9.1). An MJPEG
 * stream plays live; any other stream shows its snapshot, refreshed, with a link to the stream.
 * Disabled cameras and those hidden in the printer settings are left out.
 */
export function Cameras({ printer, refreshMs = SNAPSHOT_REFRESH_MS }: CamerasProps) {
  const { t } = useLingui();
  const listed = printer.cameras.filter((camera) => camera.enabled);
  const shown = listed.filter((camera) => !printer.hiddenCameras.includes(camera.name));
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
  return (
    <Section title={shown.length === 1 ? t`Camera` : t`Cameras`}>
      <div className="grid items-start gap-6 desk:grid-cols-2">
        {shown.map((camera) => (
          <CameraView key={camera.name} camera={camera} refreshMs={refreshMs} />
        ))}
      </div>
    </Section>
  );
}
