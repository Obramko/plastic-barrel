import type { ServiceAction } from '@plastic-barrel/core';
import { Resvg } from '@resvg/resvg-js';
import { encode as encodeJpeg } from 'jpeg-js';
import { encodeQoi } from './qoi.ts';

/**
 * The thumbnails of service files (M2c ruling R11): small pictures a printer's screen shows while
 * it prints a file that only clears a plate or notes a spool change. They are drawn as SVG, from
 * the shapes of the approved drawings in `docs/design/m2c/service-icons.png`, and rendered by
 * resvg with the Geist font committed next to this package.
 */

/** A thumbnail wanted in a file: its size and the format the slicer's list names. */
export interface ThumbnailRequest {
  width: number;
  height: number;
  /** In upper case, as written; the manager writes PNG, JPG and QOI and draws any other as PNG. */
  format: string;
}

/** A picture ready to go into a file. */
export interface EncodedThumbnail {
  format: 'PNG' | 'JPG' | 'QOI';
  bytes: Uint8Array;
}

export interface ThumbnailInput {
  action: ServiceAction;
  width: number;
  height: number;
  /** `coloured`: the colour of the action as the ground, a dark glyph. `dark`: a dark ground, a coloured glyph. */
  style: 'coloured' | 'dark';
  /** The words under or beside the glyph; drawn from 96 pixels. */
  label: string;
}

// The colours of `packages/web/src/styles/tokens.css`; the web app's raw colour check does not reach here.
const DONE = '#5ec796';
const ERR = '#f27474';
const CHECK = '#f29452';
const BUSY = '#64b4e6';
const OFF = '#958e83';
const DARK = '#18140e';
const LIGHT = '#efebe4';
const GROUND = '#121110';

// The bars of `packages/web/public/favicon.svg`, in its 64 by 64 box.
const MARK_BADGE = '#181A1F';
const MARK_LID = '#ECE9E2';
const MARK_BRASS = '#D9B064';
const MARK_BARS: Array<[x: number, y: number, width: number, fill: string]> = [
  [18, 8, 17.4, MARK_LID],
  [13, 18.5, 38, MARK_BRASS],
  [11, 29, 42, MARK_BRASS],
  [13, 39.5, 38, MARK_BRASS],
  [17, 50, 30, MARK_BRASS],
];

/** Below this side, a thumbnail has the glyph and no label. */
const LABEL_FROM = 96;
/** From this width on, a thumbnail carries the project's mark. */
const MARK_FROM = 220;

type Glyph = 'tick' | 'cross' | 'half' | 'spool' | 'repeat' | 'wrench' | 'wrench_cross';

const ACTIONS: Record<ServiceAction, { glyph: Glyph; colour: string }> = {
  cleared: { glyph: 'tick', colour: DONE },
  cleared_all_rejected: { glyph: 'cross', colour: ERR },
  cleared_some_rejected: { glyph: 'half', colour: CHECK },
  cleared_repeat: { glyph: 'repeat', colour: DONE },
  spool_replaced: { glyph: 'spool', colour: BUSY },
  repair: { glyph: 'wrench', colour: OFF },
  repair_all_rejected: { glyph: 'wrench_cross', colour: ERR },
};

const FONT_FILE = new URL('../assets/fonts/Geist-SemiBold.ttf', import.meta.url).pathname;
const FONT_FAMILY = 'Geist';

const RESVG_FONT = {
  fontFiles: [FONT_FILE],
  loadSystemFonts: false,
  defaultFontFamily: FONT_FAMILY,
};

/** A number for an SVG attribute: two decimals are far below a pixel. */
function n(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// ---------------------------------------------------------------- the glyphs

function tick(cx: number, cy: number, r: number, colour: string, w: number): string {
  const points = [
    [cx - r * 0.82, cy + r * 0.02],
    [cx - r * 0.22, cy + r * 0.62],
    [cx + r * 0.86, cy - r * 0.62],
  ];
  return `<polyline points="${points.map(([x, y]) => `${n(x ?? 0)},${n(y ?? 0)}`).join(' ')}" fill="none" stroke="${colour}" stroke-width="${n(w)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** An open circle turning clockwise, an arrowhead at its end. Angles are in degrees from 3 o'clock. */
function loop(
  cx: number,
  cy: number,
  r: number,
  colour: string,
  w: number,
  start: number,
  sweep: number,
): string {
  // The ring lies inside the circle of radius r, as a drawn arc of width w does.
  const centre = r - w / 2;
  const point = (degrees: number, radius: number): [number, number] => [
    cx + radius * Math.cos((degrees * Math.PI) / 180),
    cy + radius * Math.sin((degrees * Math.PI) / 180),
  ];
  const [x0, y0] = point(start, centre);
  const [x1, y1] = point(start + sweep, centre);
  const arc = `<path d="M${n(x0)} ${n(y0)}A${n(centre)} ${n(centre)} 0 ${sweep > 180 ? 1 : 0} 1 ${n(x1)} ${n(y1)}" fill="none" stroke="${colour}" stroke-width="${n(w)}"/>`;
  const dot = `<circle cx="${n(x0)}" cy="${n(y0)}" r="${n(w / 2)}" fill="${colour}"/>`;
  const end = ((start + sweep) * Math.PI) / 180;
  const [tx, ty] = [-Math.sin(end), Math.cos(end)];
  const [nx, ny] = [Math.cos(end), Math.sin(end)];
  const h = w * 1.9;
  const head = [
    [x1 + tx * h * 1.05, y1 + ty * h * 1.05],
    [x1 + nx * h, y1 + ny * h],
    [x1 - nx * h, y1 - ny * h],
  ];
  return `${arc}${dot}<polygon points="${head.map(([x, y]) => `${n(x ?? 0)},${n(y ?? 0)}`).join(' ')}" fill="${colour}"/>`;
}

/**
 * An open-end wrench lying from the lower left to the upper right: a round head with a slot at its
 * end and a handle with a round tip. It is drawn upright in one path and turned 45 degrees about
 * its middle, so every part stays a fraction of `r` and holds at 16 pixels.
 */
function wrench(cx: number, cy: number, r: number, colour: string): string {
  const head = r * 0.56;
  const headY = cy - r * 0.6;
  const slot = r * 0.21;
  const slotDepth = r * 0.14;
  const handle = r * 0.19;
  const tip = cy + r * 1.1;
  // The edge of the head where the slot's walls meet it.
  const mouth = headY - Math.sqrt(head * head - slot * slot);
  const headPath =
    `M${n(cx - slot)} ${n(mouth)}A${n(head)} ${n(head)} 0 1 0 ${n(cx + slot)} ${n(mouth)}` +
    `L${n(cx + slot)} ${n(headY + slotDepth)}L${n(cx - slot)} ${n(headY + slotDepth)}Z`;
  const grip = `<rect x="${n(cx - handle)}" y="${n(headY + head * 0.5)}" width="${n(handle * 2)}" height="${n(tip - headY - head * 0.5)}" rx="${n(handle)}"/>`;
  return `<g fill="${colour}" transform="rotate(45 ${n(cx)} ${n(cy)})"><path d="${headPath}"/>${grip}</g>`;
}

function glyph(kind: Glyph, cx: number, cy: number, r: number, colour: string): string {
  const w = Math.max(1, r * 0.34);
  if (kind === 'wrench') return wrench(cx, cy, r, colour);
  if (kind === 'wrench_cross') {
    // The wrench of "Repair" with a small cross in its lower right corner (clear-to-repair 6.5).
    const a = r * 0.26;
    const x = cx + r * 0.62;
    const y = cy + r * 0.62;
    const stroke = Math.max(1, r * 0.2);
    return (
      wrench(cx - r * 0.12, cy - r * 0.12, r * 0.86, colour) +
      `<path d="M${n(x - a)} ${n(y - a)}L${n(x + a)} ${n(y + a)}M${n(x - a)} ${n(y + a)}L${n(x + a)} ${n(y - a)}" fill="none" stroke="${colour}" stroke-width="${n(stroke)}" stroke-linecap="round"/>`
    );
  }
  if (kind === 'tick') return tick(cx, cy, r, colour, w);
  if (kind === 'cross') {
    const a = r * 0.72;
    return `<path d="M${n(cx - a)} ${n(cy - a)}L${n(cx + a)} ${n(cy + a)}M${n(cx - a)} ${n(cy + a)}L${n(cx + a)} ${n(cy - a)}" fill="none" stroke="${colour}" stroke-width="${n(w)}" stroke-linecap="round"/>`;
  }
  if (kind === 'half') {
    // A ring with its left half filled.
    const ring = Math.max(1, r * 0.2);
    return (
      `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r - ring / 2)}" fill="none" stroke="${colour}" stroke-width="${n(ring)}"/>` +
      `<path d="M${n(cx)} ${n(cy - r)}A${n(r)} ${n(r)} 0 0 0 ${n(cx)} ${n(cy + r)}Z" fill="${colour}"/>`
    );
  }
  if (kind === 'repeat') {
    // A tick inside a loop arrow: cleared, and the plate prints again.
    return (
      loop(cx, cy, r * 0.98, colour, Math.max(1, r * 0.2), -40, 285) +
      tick(cx, cy + r * 0.04, r * 0.52, colour, Math.max(1, r * 0.22))
    );
  }
  // A spool seen from the side: two flanges and the wound filament between them.
  const flangeWidth = r * 0.92;
  const flange = r * 0.27;
  const radius = flange * 0.45;
  const coreWidth = r * 0.64;
  const top = cy - r + flange + r * 0.09;
  const bottom = cy + r - flange - r * 0.09;
  const gap = r * 0.1;
  const height = (bottom - top - gap * 2) / 3;
  let out =
    `<rect x="${n(cx - flangeWidth)}" y="${n(cy - r)}" width="${n(flangeWidth * 2)}" height="${n(flange)}" rx="${n(radius)}" fill="${colour}"/>` +
    `<rect x="${n(cx - flangeWidth)}" y="${n(cy + r - flange)}" width="${n(flangeWidth * 2)}" height="${n(flange)}" rx="${n(radius)}" fill="${colour}"/>`;
  for (let i = 0; i < 3; i++)
    out += `<rect x="${n(cx - coreWidth)}" y="${n(top + i * (height + gap))}" width="${n(coreWidth * 2)}" height="${n(height)}" fill="${colour}"/>`;
  return out;
}

// ---------------------------------------------------------------- the text

/** The width of a text at 100 pixels, measured by resvg from the font itself. */
const widths = new Map<string, number>();

function widthAt100(text: string): number {
  const known = widths.get(text);
  if (known !== undefined) return known;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="400"><text x="0" y="200" font-family="${FONT_FAMILY}" font-size="100" xml:space="preserve">${escapeXml(text)}</text></svg>`;
  const box = new Resvg(svg, { font: RESVG_FONT }).getBBox();
  const width = box?.width ?? text.length * 55;
  widths.set(text, width);
  return width;
}

function wrap(label: string, size: number, room: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of label.split(/\s+/).filter((part) => part !== '')) {
    const joined = line === '' ? word : `${line} ${word}`;
    if (line === '' || (widthAt100(joined) * size) / 100 <= room) line = joined;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** A line of text on its own centre line; `anchor` says what x means. */
function textLine(
  line: string,
  x: number,
  centre: number,
  size: number,
  colour: string,
  anchor: 'start' | 'middle',
): string {
  // The baseline sits a little under the middle of the line: a capital is about 0.7 em tall.
  const baseline = centre + size * 0.35;
  return `<text x="${n(x)}" y="${n(baseline)}" font-family="${FONT_FAMILY}" font-weight="600" font-size="${n(size)}" text-anchor="${anchor}" fill="${colour}">${escapeXml(line)}</text>`;
}

// ---------------------------------------------------------------- the picture

function mark(width: number, height: number, badge: boolean): string {
  const size = width >= 300 ? 44 : 26;
  const pad = Math.max(5, Math.floor(size / 4));
  if (height < size + pad * 2) return '';
  const bars = MARK_BARS.map(
    ([x, y, w, fill]) =>
      `<rect x="${x}" y="${y}" width="${w}" height="7" rx="3.5" fill="${fill}"/>`,
  ).join('');
  const ground = badge ? `<rect width="64" height="64" rx="14" fill="${MARK_BADGE}"/>` : '';
  return `<svg x="${width - size - pad}" y="${pad}" width="${size}" height="${size}" viewBox="0 0 64 64">${ground}${bars}</svg>`;
}

/**
 * The SVG of a thumbnail. A side under 96 pixels gets the glyph alone; a wide picture has the
 * glyph on the left and the label on the right; any other has the glyph above the label. From 220
 * pixels wide the project's mark sits in the top right corner.
 */
export function thumbnailSvg(input: ThumbnailInput): string {
  const { width: W, height: H, style, label } = input;
  const { glyph: kind, colour } = ACTIONS[input.action];
  const ground = style === 'dark' ? GROUND : colour;
  const ink = style === 'dark' ? colour : DARK;
  const text = style === 'dark' ? LIGHT : DARK;

  let body = '';
  if (Math.min(W, H) < LABEL_FROM) {
    body = glyph(kind, W / 2, H / 2, Math.min(W, H) * 0.36, ink);
  } else if (W > H * 1.4) {
    body = glyph(kind, H * 0.48, H / 2, H * 0.3, ink);
    const x = H * 0.92;
    // The mark takes the top right, so the label keeps clear of it.
    const room = W - x - W * 0.05 - (W >= MARK_FROM ? W * 0.1 : 0);
    let size = Math.floor(H * 0.17);
    const longest = Math.max(0, ...label.split(/\s+/).map((word) => widthAt100(word)));
    if (longest > 0 && (longest * size) / 100 > room)
      size = Math.floor(((room * 100) / longest) * 4) / 4;
    const lines = wrap(label, size, room);
    const lineHeight = size * 1.2;
    const first = H / 2 - (lineHeight * lines.length) / 2;
    body += lines
      .map((line, i) => textLine(line, x, first + lineHeight * (i + 0.5), size, text, 'start'))
      .join('');
  } else {
    const size = Math.floor(H * 0.125);
    const lines = wrap(label, size, W * 0.92);
    const lineHeight = size * 1.18;
    const textHeight = lineHeight * lines.length;
    const area = H - textHeight - H * 0.1;
    body = glyph(kind, W / 2, area / 2 + H * 0.03, Math.min(area * 0.4, W * 0.34), ink);
    const first = H - textHeight - H * 0.05;
    body += lines
      .map((line, i) => textLine(line, W / 2, first + lineHeight * (i + 0.5), size, text, 'middle'))
      .join('');
  }
  if (W >= MARK_FROM) body += mark(W, H, style === 'coloured');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${ground}"/>${body}</svg>`;
}

/** Draws the thumbnail of a service action as a PNG. */
export async function drawThumbnail(input: ThumbnailInput): Promise<Uint8Array> {
  const resvg = new Resvg(thumbnailSvg(input), {
    font: RESVG_FONT,
    fitTo: { mode: 'original' },
  });
  return new Uint8Array(resvg.render().asPng());
}

// ---------------------------------------------------------------- the formats

/**
 * Reads a list such as `32x32/PNG,300x300/PNG` (the form a slicer writes it in). A format is read
 * in upper case and defaults to PNG; an item that is not a size is left out.
 */
export function parseThumbnailList(value: string): ThumbnailRequest[] {
  const out: ThumbnailRequest[] = [];
  for (const item of value.split(',')) {
    const match = /^\s*([1-9][0-9]{0,3})x([1-9][0-9]{0,3})(?:\/([A-Za-z0-9]+))?\s*$/.exec(item);
    if (match === null) continue;
    out.push({
      width: Number(match[1]),
      height: Number(match[2]),
      format: (match[3] ?? 'PNG').toUpperCase(),
    });
  }
  return out;
}

/**
 * The RGBA pixels of a PNG, read by resvg: the picture is drawn into an SVG of its own size and
 * rendered again, which needs no decoder of our own.
 */
function pixelsOf(png: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const href = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image width="${width}" height="${height}" image-rendering="optimizeSpeed" href="${href}"/></svg>`;
  // The picture holds no text. Without this resvg reads every system font first, which takes most
  // of a second on a machine with a few thousand of them.
  const rendered = new Resvg(svg, {
    font: { loadSystemFonts: false },
    fitTo: { mode: 'original' },
  }).render();
  return { width, height, data: new Uint8Array(rendered.pixels) };
}

/**
 * Puts a PNG into the format a file asks for. PNG stays as it is; JPG goes through jpeg-js and QOI
 * through our own encoder. A format the manager cannot write, COLPIC among them, comes back as the
 * PNG of the same size.
 */
export function encodeThumbnail(png: Uint8Array, format: string): EncodedThumbnail {
  const wanted = format.toUpperCase();
  if (wanted === 'JPG' || wanted === 'JPEG') {
    const picture = pixelsOf(png);
    const jpeg = encodeJpeg(
      { width: picture.width, height: picture.height, data: Buffer.from(picture.data) },
      90,
    );
    return { format: 'JPG', bytes: new Uint8Array(jpeg.data) };
  }
  if (wanted === 'QOI') return { format: 'QOI', bytes: encodeQoi(pixelsOf(png)) };
  return { format: 'PNG', bytes: png };
}

const BASE64_LINE = 78;

/**
 * The comment lines a slicer puts into a gcode file for its thumbnails: `; thumbnail begin WxH N`
 * for PNG, `; thumbnail_JPG begin` and `; thumbnail_QOI begin` for the others, N the length of the
 * base64 text, which comes in lines of 78 characters. The block ends with a newline.
 */
export function thumbnailBlock(
  thumbnails: ReadonlyArray<{
    width: number;
    height: number;
    format: 'PNG' | 'JPG' | 'QOI';
    bytes: Uint8Array;
  }>,
): string {
  let out = '';
  for (const thumbnail of thumbnails) {
    const text = Buffer.from(thumbnail.bytes).toString('base64');
    const name = thumbnail.format === 'PNG' ? 'thumbnail' : `thumbnail_${thumbnail.format}`;
    out += `;\n; ${name} begin ${thumbnail.width}x${thumbnail.height} ${text.length}\n`;
    for (let at = 0; at < text.length; at += BASE64_LINE)
      out += `; ${text.slice(at, at + BASE64_LINE)}\n`;
    out += `; ${name} end\n;\n`;
  }
  return out;
}
