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
