/**
 * How a client can show a camera's stream: `mjpeg` is a stream of pictures that a browser shows as
 * an image; `other` needs a player the manager does not have (WebRTC, HLS and such), so a client
 * shows the snapshot instead and links to the stream.
 */
export type CameraStreamFormat = 'mjpeg' | 'other';

/** Clockwise rotation, in degrees, that makes the camera's picture upright. */
export type CameraRotation = 0 | 90 | 180 | 270;

/**
 * A camera of a printer, as the printer's software lists it (spec 4.9). The browser loads the
 * pictures straight from the URLs; whether it can reach them is the user's network (spec 4.9.1).
 */
export interface Camera {
  /** Unique per printer, such as `Whisker cam`. */
  name: string;
  /** The printer software's own id of the entry; absent where it gives none. */
  uid?: string;
  /** False when the printer's software says the camera is off; clients do not show it. */
  enabled: boolean;
  /** The streaming software as the printer names it, such as `mjpegstreamer`; null when unnamed. */
  service: string | null;
  streamFormat: CameraStreamFormat;
  /** Absolute http or https URL of the stream, or null without a usable one. */
  streamUrl: string | null;
  /** Absolute http or https URL of one current picture, or null without a usable one. */
  snapshotUrl: string | null;
  rotation: CameraRotation;
  flipHorizontal: boolean;
  flipVertical: boolean;
  /** Width divided by height of the picture before rotation, or null when the printer does not say. */
  aspectRatio: number | null;
}

/** Whether two camera lists say the same, in the same order. */
export function sameCameras(a: readonly Camera[], b: readonly Camera[]): boolean {
  return (
    a.length === b.length &&
    a.every((camera, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        (Object.keys(camera) as (keyof Camera)[]).every((key) => camera[key] === other[key])
      );
    })
  );
}

/** The path under which the farm serves a camera to other apps by its key (cameras in other apps spec). */
export const CAMERA_FEED_PATH = '/api/camera-feeds/';

const FEED_PATH = /^\/api\/camera-feeds\/([A-Za-z0-9_-]+)\/(?:stream|snapshot)$/;

/**
 * The key in a URL of the farm's camera feed routes, on any host, or null for any other URL. A
 * webcam entry with such a URL is one the farm wrote into the printer, never a camera of its own.
 */
export function feedKeyOf(url: string | null): string | null {
  if (url === null || url.trim() === '') return null;
  try {
    return FEED_PATH.exec(new URL(url, 'http://host.invalid').pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** A webcam entry of the farm in a printer's webcam list, with the key in its URLs. */
export interface FarmWebcam {
  /** The printer software's id of the entry; null where it gives none. */
  uid: string | null;
  name: string;
  key: string;
}

/** What the farm writes as its webcam entry for one camera; with a uid it changes that entry. */
export interface FarmWebcamWrite {
  uid: string | null;
  name: string;
  streamUrl: string;
  snapshotUrl: string;
  rotation: CameraRotation;
  flipHorizontal: boolean;
  flipVertical: boolean;
  /** `W:H`, as the printer software takes it; null leaves it out. */
  aspectRatio: string | null;
}

/** Whether two lists of farm webcam entries say the same, in the same order. */
export function sameFarmWebcams(a: readonly FarmWebcam[], b: readonly FarmWebcam[]): boolean {
  return (
    a.length === b.length &&
    a.every((one, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        one.uid === other.uid &&
        one.name === other.name &&
        one.key === other.key
      );
    })
  );
}

/** What writes the farm's webcam entries and Fluidd's camera on one printer (ADR 0023). */
export interface FarmWebcamWriter {
  /** Writes an entry and gives its uid; with a uid it changes that farm entry. */
  write(entry: FarmWebcamWrite): Promise<string>;
  remove(uid: string): Promise<void>;
  /** The camera Fluidd shows, an entry's uid or `all`; null when it has none. */
  fluiddCamera(): Promise<string | null>;
  setFluiddCamera(value: string): Promise<void>;
}
