/**
 * The line that makes a print announce its plate version on the printer's console (R4). Klipper
 * answers an unknown command with an info line and goes on printing, so it is harmless without
 * `[respond]`.
 */
export function markerLine(versionId: string): string {
  return `RESPOND TYPE=command MSG="action:plastic_barrel_version ${versionId}"`;
}

const ANNOUNCED = /action:plastic_barrel_version ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/;

/** The version a console line announces through the marker (R4); null for any other line. */
export function announcedVersion(line: string): string | null {
  return ANNOUNCED.exec(line)?.[1] ?? null;
}

/** Puts the marker into a byte stream: each call returns the bytes to pass on, possibly none. */
export interface GcodeMarker {
  push(chunk: Uint8Array): Uint8Array[];
  end(): Uint8Array[];
}

/** How much of a file's start the marker looks at for thumbnails (R4). */
const HEAD_BYTES = 2 * 1024 * 1024;
const NEWLINE = 0x0a;

const THUMBNAIL_BEGIN = /^;\s*thumbnail(_\w+)? begin/;
const THUMBNAIL_END = /^;\s*thumbnail(_\w+)? end/;
const THUMBNAIL_BLOCK_END = /^;\s*THUMBNAIL_BLOCK_END/;

/**
 * Inserts the marker once (R4): after the last thumbnail block of the file's head (and the
 * `THUMBNAIL_BLOCK_END` line that closes it), or after the first comment block when the head has
 * no thumbnail, so slicer and metadata detection still read the start of the file as they did. The
 * head is the comment lines before the first command, at most `headBytes`; a thumbnail still open
 * at that point gets the marker at the last line end inside it. Only the head is held; everything
 * after the marker passes straight through.
 */
export function createMarker(versionId: string, options: { headBytes?: number } = {}): GcodeMarker {
  const headBytes = options.headBytes ?? HEAD_BYTES;
  const marker = new TextEncoder().encode(`${markerLine(versionId)}\n`);
  const decoder = new TextDecoder();
  let head = new Uint8Array(0);
  let length = 0;
  let lineStart = 0;
  let done = false;
  /** Where the marker goes after the last thumbnail, the first comment block, or the last line. */
  let afterThumbnail: number | null = null;
  let thumbnailOpen = false;
  let afterFirstBlock: number | null = null;
  let firstBlockOver = false;
  let lastLineEnd = 0;

  function append(chunk: Uint8Array): void {
    if (length + chunk.length > head.length) {
      const grown = new Uint8Array(Math.max(head.length * 2, length + chunk.length, 4096));
      grown.set(head.subarray(0, length));
      head = grown;
    }
    head.set(chunk, length);
    length += chunk.length;
  }

  function insert(at: number): Uint8Array[] {
    done = true;
    const before = head.subarray(0, at);
    const needsNewline = at > 0 && before[at - 1] !== NEWLINE;
    const out = [before, ...(needsNewline ? [new Uint8Array([NEWLINE])] : []), marker];
    if (at < length) out.push(head.subarray(at, length));
    head = new Uint8Array(0);
    return out.filter((part) => part.length > 0);
  }

  /** Looks at one whole line; returns where to insert when the head ends with it. */
  function line(start: number, end: number): number | null {
    const text = decoder.decode(head.subarray(start, end)).trim();
    if (text === '') {
      if (afterFirstBlock !== null) firstBlockOver = true;
      return null;
    }
    if (!text.startsWith(';')) return start;
    if (!firstBlockOver) afterFirstBlock = end;
    if (THUMBNAIL_BEGIN.test(text)) thumbnailOpen = true;
    else if (THUMBNAIL_END.test(text)) {
      thumbnailOpen = false;
      afterThumbnail = end;
    } else if (THUMBNAIL_BLOCK_END.test(text) && afterThumbnail === start) afterThumbnail = end;
    return null;
  }

  function place(fallback: number): number {
    if (thumbnailOpen) return lastLineEnd;
    return afterThumbnail ?? afterFirstBlock ?? fallback;
  }

  return {
    push(chunk) {
      if (done) return chunk.length === 0 ? [] : [chunk];
      append(chunk);
      for (let i = length - chunk.length; i < length; i++) {
        if (head[i] !== NEWLINE) continue;
        const commandAt = line(lineStart, i + 1);
        if (commandAt !== null) return insert(place(commandAt));
        lineStart = i + 1;
        lastLineEnd = lineStart;
        if (lastLineEnd >= headBytes) return insert(place(lastLineEnd));
      }
      if (length >= headBytes) return insert(place(lastLineEnd));
      return [];
    },
    end() {
      if (done) return [];
      if (lineStart < length) {
        const commandAt = line(lineStart, length);
        if (commandAt !== null) return insert(place(commandAt));
        lastLineEnd = length;
      }
      return insert(place(length));
    },
  };
}
