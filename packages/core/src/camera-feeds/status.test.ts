import { describe, expect, it } from 'vitest';
import type { Camera } from '../camera.ts';
import type { CameraFeedRecord } from './feed.ts';
import { feedStatus } from './status.ts';

const cam: Camera = {
  name: 'Cam',
  uid: 'u1',
  enabled: true,
  service: 'mjpegstreamer',
  streamFormat: 'mjpeg',
  streamUrl: 'http://mittens.local/webcam/?action=stream',
  snapshotUrl: 'http://mittens.local/webcam/?action=snapshot',
  rotation: 0,
  flipHorizontal: false,
  flipVertical: false,
  aspectRatio: null,
};
const webrtc: Camera = { ...cam, service: 'webrtc-go2rtc', streamFormat: 'other' };
const feed: CameraFeedRecord = {
  id: 'f',
  printerId: 'mittens',
  camera: 'Cam',
  key: 'k',
  state: 'written',
  uid: 'f1',
  failure: null,
  createdBy: null,
  createdAt: new Date('2026-12-13T10:00:00Z'),
};
const entry = { uid: 'f1', name: 'Cam (farm)', key: 'k' };

describe('feedStatus', () => {
  it('tells each status apart', () => {
    expect(feedStatus({ camera: cam, feed: null, entries: [] })).toBe('off');
    expect(feedStatus({ camera: webrtc, feed: null, entries: [] })).toBe('not_mjpeg');
    expect(
      feedStatus({ camera: cam, feed: { ...feed, state: 'pending_write' }, entries: null }),
    ).toBe('waiting');
    expect(feedStatus({ camera: cam, feed, entries: [entry] })).toBe('on');
    expect(feedStatus({ camera: cam, feed, entries: null })).toBe('on');
    expect(feedStatus({ camera: cam, feed, entries: [] })).toBe('removed_on_printer');
    expect(feedStatus({ camera: null, feed, entries: [entry] })).toBe('camera_gone');
    expect(
      feedStatus({
        camera: cam,
        feed: { ...feed, state: 'pending_remove', key: null },
        entries: [],
      }),
    ).toBe('removing');
    expect(feedStatus({ camera: cam, feed: { ...feed, failure: 'refused' }, entries: [] })).toBe(
      'failed',
    );
  });
});
