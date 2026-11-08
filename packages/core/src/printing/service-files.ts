/**
 * What a service file or macro tells the manager happened at a printer: a plate cleared with an
 * outcome, or a spool replaced (M2c ruling R9, R10). The names are the ones the farm raises on
 * `serviceAction`.
 */
export const SERVICE_ACTIONS = [
  'cleared',
  'cleared_all_rejected',
  'cleared_some_rejected',
  'cleared_repeat',
  'spool_replaced',
] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

/** One item of a thumbnail list: width, height and format, such as `32x32/PNG`. */
const THUMBNAIL_ITEM = /^([1-9][0-9]{0,3})x([1-9][0-9]{0,3})\/[A-Za-z0-9]+$/;

/** The largest side of a service thumbnail, in pixels. */
const THUMBNAIL_MAX_SIDE = 1024;

/**
 * Whether the text is a list of thumbnails in the form a slicer writes it: items of `WxH/FORMAT`
 * separated by commas, each side from 1 to 1024 pixels, as in `32x32/PNG,300x300/PNG`.
 */
export function checkThumbnailList(value: string): boolean {
  if (value === '') return false;
  return value.split(',').every((item) => {
    const match = THUMBNAIL_ITEM.exec(item);
    if (match === null) return false;
    return Number(match[1]) <= THUMBNAIL_MAX_SIDE && Number(match[2]) <= THUMBNAIL_MAX_SIDE;
  });
}
