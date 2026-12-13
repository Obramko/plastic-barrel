import type { Camera, FarmWebcam } from '../camera.ts';
import type { CameraFeedRecord } from './feed.ts';

/** How a camera stands for other apps, as the list of cameras shows it (spec, section 2). */
export type CameraFeedStatus =
  | 'off'
  | 'not_mjpeg'
  | 'waiting'
  | 'on'
  | 'removed_on_printer'
  | 'camera_gone'
  | 'removing'
  | 'failed';

/**
 * The status of one camera's feed. `camera` is the enabled camera of that name, null when the
 * printer no longer has it; `entries` the farm's webcam entries as last read, null when they were
 * not read on this connection.
 */
export function feedStatus(input: {
  camera: Camera | null;
  feed: CameraFeedRecord | null;
  entries: readonly FarmWebcam[] | null;
}): CameraFeedStatus {
  const { camera, feed, entries } = input;
  if (feed === null) return camera?.streamFormat === 'mjpeg' ? 'off' : 'not_mjpeg';
  if (feed.state === 'pending_remove') return 'removing';
  if (feed.failure !== null) return 'failed';
  if (camera === null) return 'camera_gone';
  if (feed.state === 'pending_write') return 'waiting';
  if (entries === null) return 'on';
  return entries.some((entry) => entry.key === feed.key) ? 'on' : 'removed_on_printer';
}
