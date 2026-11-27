import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Busboy, type BusboyHeaders } from '@fastify/busboy';

/** The first `modified` a file gets; each later write is a second on, so times differ. */
const FIRST_MODIFIED_S = 1_793_100_000;

/** One upload the printer received, kept or refused. */
export interface SimUpload {
  path: string;
  sizeBytes: number;
  checksum: string | null;
  /** The request's `Content-Length`; null for a chunked one. */
  contentLength: number | null;
}

interface SimFile {
  bytes: Uint8Array;
  modifiedS: number;
}

/** The `gcodes` root of a simulated printer, held in memory: it stores test files only. */
export class SimFiles {
  /** Takes an upload into the `config` root; the sim sets it, and without it only `gcodes` takes uploads. */
  configSink: ((path: string, text: string) => void) | null = null;
  /** The paths uploaded into the `config` root, in order; `uploads` holds only print files. */
  readonly configUploads: string[] = [];
  /** The file the printer prints now; uploads over it are refused. */
  inUse: string | null = null;
  /** Every upload received, in order. */
  readonly uploads: SimUpload[] = [];
  /** How many uploads are in progress now, from their request to their answer. */
  uploading = 0;
  #files = new Map<string, SimFile>();
  #nextModifiedS = FIRST_MODIFIED_S;
  #failChecksum = 0;
  #failUpload = false;
  #garble = 0;
  /** Set while uploads wait unread; see `holdUploads`. */
  #held: Promise<void> | null = null;
  /** Set while downloads stop after their start; see `holdDownloads`. */
  #heldDownloads: Promise<void> | null = null;
  #breakDownload = false;
  /** What `get_directory` adds to a file when asked for extended metadata, by path. */
  #metadata = new Map<string, Record<string, unknown>>();
  /** The disk's size and what other things than these files take of it; null for a fixed disk. */
  #diskSize: { totalBytes: number; otherUsedBytes: number } | null = null;

  /**
   * From now on the disk is `totalBytes` large, `otherUsedBytes` of it taken by other things, and the
   * files held here take the rest: `disk_usage` follows them, and an upload that does not fit is
   * refused with 507 and kept nowhere.
   */
  setDiskSize(totalBytes: number, otherUsedBytes: number): void {
    this.#diskSize = { totalBytes, otherUsedBytes };
  }

  /** What `disk_usage` answers for a disk of a set size; null while the disk is fixed. */
  disk(): { total: number; used: number; free: number } | null {
    if (this.#diskSize === null) return null;
    const { totalBytes, otherUsedBytes } = this.#diskSize;
    let used = otherUsedBytes;
    for (const file of this.#files.values()) used += file.bytes.byteLength;
    return { total: totalBytes, used, free: Math.max(0, totalBytes - used) };
  }

  /** A file a person put there, not through the manager. */
  put(path: string, bytes: Uint8Array, modifiedS?: number): void {
    this.#files.set(path, { bytes, modifiedS: modifiedS ?? this.#nextModifiedS++ });
  }

  get(path: string): Uint8Array | null {
    return this.#files.get(path)?.bytes ?? null;
  }

  /** What the printer read from a file: `slicer`, `estimated_time`, `thumbnails` and the like. */
  setMetadata(path: string, metadata: Record<string, unknown>): void {
    this.#metadata.set(path, metadata);
  }

  /** Whether a folder exists: the root always, any other when a file lies somewhere under it. */
  hasDir(dir: string): boolean {
    return dir === '' || [...this.#files.keys()].some((path) => path.startsWith(`${dir}/`));
  }

  /** What `server.files.get_directory` lists of one folder; `''` is the root. */
  list(
    dir: string,
    extended = false,
  ): {
    dirs: Array<{ dirname: string; size: number; modified: number; permissions: string }>;
    files: Array<{
      filename: string;
      size: number;
      modified: number;
      permissions: string;
      [metadata: string]: unknown;
    }>;
  } {
    const prefix = dir === '' ? '' : `${dir}/`;
    const dirs = new Map<string, number>();
    const files = [];
    for (const [path, file] of this.#files) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash === -1) {
        files.push({
          ...(extended ? this.#metadata.get(path) : {}),
          filename: rest,
          size: file.bytes.byteLength,
          modified: file.modifiedS,
          permissions: 'rw',
        });
        continue;
      }
      const name = rest.slice(0, slash);
      dirs.set(name, Math.max(dirs.get(name) ?? 0, file.modifiedS));
    }
    return {
      dirs: [...dirs]
        .map(([dirname, modified]) => ({ dirname, size: 4096, modified, permissions: 'rw' }))
        .sort((a, b) => a.dirname.localeCompare(b.dirname)),
      files: files.sort((a, b) => a.filename.localeCompare(b.filename)),
    };
  }

  /** What `server.files.list` answers for the root: every file, at any depth. */
  all(): Array<{ path: string; size: number; modified: number; permissions: string }> {
    return [...this.#files]
      .map(([path, file]) => ({
        path,
        size: file.bytes.byteLength,
        modified: file.modifiedS,
        permissions: 'rw',
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The next upload answers 422 whatever its checksum; each call adds one. */
  failChecksumOnce(): void {
    this.#failChecksum += 1;
  }

  /** Removes a file, as a person at the printer would. */
  delete(path: string): void {
    this.#files.delete(path);
  }

  /** The next upload answers 500, as a printer that broke off in the middle would. */
  failUploadOnce(): void {
    this.#failUpload = true;
  }

  /**
   * The next upload stores other bytes than it received (the junk of another upload after them) and
   * answers 201 without checking its checksum, as an old Moonraker that lost its temporary file to a
   * second upload does; each call adds one.
   */
  garbleNextUpload(): void {
    this.#garble += 1;
  }

  /** Uploads wait unread until the returned function is called, as on a stalled network. */
  holdUploads(): () => void {
    let release = () => {};
    this.#held = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      this.#held = null;
      release();
    };
  }

  /** A file as Moonraker's upload and move answers describe it. */
  item(path: string): Record<string, unknown> {
    const file = this.#files.get(path);
    return {
      path,
      root: 'gcodes',
      modified: file?.modifiedS,
      size: file?.bytes.byteLength,
      permissions: 'rw',
    };
  }

  /** `server.files.move`; a file keeps its time. Answers false for a file it does not have. */
  move(source: string, dest: string): boolean {
    const file = this.#files.get(source);
    if (file === undefined) return false;
    this.#files.delete(source);
    this.#files.set(dest, file);
    return true;
  }

  /** The next download breaks off after its first KiB, as when the printer drops the connection. */
  breakDownloadOnce(): void {
    this.#breakDownload = true;
  }

  /** Downloads send their first KiB and stop until the returned function is called. */
  holdDownloads(): () => void {
    let release = () => {};
    this.#heldDownloads = new Promise((resolve) => {
      release = resolve;
    });
    return () => {
      this.#heldDownloads = null;
      release();
    };
  }

  /** Moonraker's `GET /server/files/gcodes/{path}`. */
  async serveDownload(path: string, res: ServerResponse): Promise<void> {
    const bytes = this.get(path);
    if (bytes === null) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': bytes.byteLength,
    });
    if (this.#breakDownload) {
      this.#breakDownload = false;
      res.write(bytes.subarray(0, 1024), () => res.destroy());
      return;
    }
    if (this.#heldDownloads !== null) {
      res.write(bytes.subarray(0, 1024));
      await this.#heldDownloads;
      res.end(bytes.subarray(1024));
      return;
    }
    res.end(bytes);
  }

  /** Moonraker's `POST /server/files/upload`. */
  async serveUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Some printers' Moonraker writes every upload to one temporary file, so an upload that
    // starts while another is in progress loses that file and answers 500.
    const overlapping = this.uploading > 0;
    this.uploading += 1;
    res.once('close', () => {
      this.uploading -= 1;
    });
    await this.#held;
    const fields = new Map<string, string>();
    const chunks: Buffer[] = [];
    let name: string | null = null;
    const busboy = new Busboy({ headers: req.headers as BusboyHeaders, defCharset: 'utf8' });
    busboy.on('field', (field, value) => fields.set(field, value));
    busboy.on('file', (_field, stream, filename) => {
      name = filename;
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    });
    busboy.on('finish', () => {
      if (name === null) {
        res.writeHead(400).end('No file in the form');
        return;
      }
      const dir = (fields.get('path') ?? '').replace(/^\/+|\/+$/g, '');
      const path = dir === '' ? name : `${dir}/${name}`;
      const length = req.headers['content-length'];
      this.#store(
        { path, contentLength: length === undefined ? null : Number(length) },
        fields,
        Buffer.concat(chunks),
        res,
        overlapping,
      );
    });
    busboy.on('error', (error: Error) => res.writeHead(400).end(error.message));
    req.pipe(busboy);
  }

  #store(
    request: { path: string; contentLength: number | null },
    fields: Map<string, string>,
    bytes: Uint8Array,
    res: ServerResponse,
    overlapping: boolean,
  ): void {
    const { path, contentLength } = request;
    const checksum = fields.get('checksum') ?? null;
    const root = fields.get('root') ?? 'gcodes';
    if (root === 'config' && this.configSink !== null) {
      this.configUploads.push(path);
      this.configSink(path, Buffer.from(bytes).toString('utf8'));
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ item: { path, root: 'config' }, action: 'create_file' }));
      return;
    }
    this.uploads.push({ path, sizeBytes: bytes.byteLength, checksum, contentLength });
    if (root !== 'gcodes') {
      res.writeHead(400).end('Only the gcodes root takes uploads here');
      return;
    }
    if (path === this.inUse) {
      res.writeHead(403).end('File is loaded, upload not permitted');
      return;
    }
    if (overlapping) {
      res.writeHead(500).end('Upload Write Error: the temporary file is gone');
      return;
    }
    if (this.#failUpload) {
      this.#failUpload = false;
      res.writeHead(500).end('The upload broke off');
      return;
    }
    const disk = this.disk();
    const replaced = this.#files.get(path)?.bytes.byteLength ?? 0;
    if (disk !== null && bytes.byteLength > disk.free + replaced) {
      res.writeHead(507).end('Insufficient disk space');
      return;
    }
    let stored = bytes;
    if (this.#garble > 0) {
      this.#garble -= 1;
      const junk = new TextEncoder().encode('; the rest of another upload\nG1 X10 Y10 E1\n');
      stored = Buffer.concat([bytes, junk]);
    } else {
      const failed = this.#failChecksum > 0;
      this.#failChecksum = Math.max(0, this.#failChecksum - 1);
      const wrong =
        checksum !== null && createHash('sha256').update(bytes).digest('hex') !== checksum;
      if (failed || wrong) {
        res.writeHead(422).end('File checksum mismatch');
        return;
      }
    }
    const action = this.#files.has(path) ? 'modify_file' : 'create_file';
    this.put(path, new Uint8Array(stored));
    res
      .writeHead(201, { 'content-type': 'application/json' })
      .end(JSON.stringify({ item: this.item(path), action }));
  }
}
