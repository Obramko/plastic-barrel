/**
 * Where a feed stands with its entry on the printer (cameras in other apps spec, section 6):
 * `pending_write` waits for the printer to write it, `written` is on the printer, `pending_remove`
 * waits for the printer to remove it and has no key any more.
 */
export type CameraFeedState = 'pending_write' | 'written' | 'pending_remove';

/** One camera of one printer that other apps may watch through the farm, as stored. */
export interface CameraFeedRecord {
  id: string;
  printerId: string;
  /** The camera's name on the printer. */
  camera: string;
  /** The key in the feed's URLs; null once the feed was turned off. */
  key: string | null;
  state: CameraFeedState;
  /** The printer software's id of the entry the farm wrote; null before it was written. */
  uid: string | null;
  /** Why the last write to the printer failed; null when it worked. */
  failure: string | null;
  createdBy: string | null;
  createdAt: Date;
}
