# Gcode compression: design

Status: designed with the owner on 2026-11-07. Not built. It is backlog item {12.4bl} of the main design
(`2026-10-25-farm-manager-design.md`) and extends the file storage design
(`2026-10-30-file-storage-design.md`, called F21 below).

A farm's sliced files are its largest stored data, and gcode is text that compresses well. On one farm, 34
large files take 1004 MB, with a median of 23 MB and a largest file of 91 MB. Printers still get plain gcode,
because Moonraker takes nothing else, so the saving is disk space on the server. It matters most on a small
server, such as a Raspberry Pi with an SD card.

Measured with the streams of `node:zlib` on files of 22 and 87 MiB, on a laptop:

| zstd level | Size against the plain file | Speed |
|---|---|---|
| 3 | 18 to 19 % | 165 to 197 MiB/s |
| 6 | about 16 % | 74 to 81 MiB/s |
| 9 | 13.5 to 14.5 % | about 50 MiB/s |

On one 8.8 MB file, gzip level 6 gave 27 % in 0.38 s, xz level 6 gave 10 % in 3.4 s and zstd level 19 gave
11 % in 4.1 s. zstd is built into Node 24, so nothing new is installed.

## The choice

1. The storage layer compresses. Everything above it (analysis, marking, sending to printers, downloads)
   keeps reading plain gcode through `FileStore.open`.
2. A file's identity stays that of its plain bytes. `sha256` and `size_bytes` in `stored_files` describe the
   plain content, so deduplication, the checksum sent to Moonraker, upload progress and the free-space check
   on a printer do not change.
3. Only gcode is compressed. Pictures are compressed already, and configuration files are small and live in
   the database.
4. New files follow two farm settings: a switch and a level. The switch is on by default on every farm,
   including one that upgrades, and the level is 3.
5. Files already stored change only when a person presses "Repack" in the same place. An upgrade touches
   none of them.
6. Original and marked copies are both compressed. Dropping the marked copy would halve what is left, and it
   is backlog item {12.4bm}. That was built in December 2026: the marked copy keeps no bytes and is made
   from the compressed original when it is read (file storage design, section 2, backend `built`).

## 1. Settings

Two farm settings in their own Compression section of Farm settings, Files. Storage and Configuration
backups moved from General to the same tab, as sections of their own:

| Setting | Type | Default | Meaning |
|---|---|---|---|
| `gcodeCompress` | `on` or `off` | `on` | Whether new gcode files are stored compressed. |
| `gcodeCompressLevel` | integer, 1 to 19 | 3 | The zstd level of new gcode files. |

Both apply to files stored from then on, as the other storage settings do (F21 section 3). Level 3 suits a
server with spare disk. The documentation advises level 9 on a Raspberry Pi, where disk space is worth more
than a few seconds per upload (section 8). Levels above 19 need far more memory and are not offered.

## 2. What is stored

`stored_files` gets two columns, described through `describeTable`:

| Column | Meaning |
|---|---|
| `stored_bytes` | The size of the bytes the backend holds. Equal to `size_bytes` for a plain file. |
| `zstd_level` | The zstd level the bytes were compressed at; null for a plain file. |

The bytes are a standard zstd frame with its checksum on, so `zstd -d` reads a file off the volume and the
printer agent ({12.4bh}) can unpack one later. The disk path stays `blobs/ab/cd/<sha256>`, in both forms.

Compression happens above the backends, so `disk` and `database` hold whatever they are given. The 16 MiB
limit of the `database` backend and the farm's `gcodeMaxMiB` both apply to the plain file, as they always
have, so that any stored file can also be unpacked.

## 3. Storing a file

`put` stays a single stream that never holds a file in memory (F21 section 4). The meter sees the plain
bytes, so the kind's check, the size limit and the hash work as before, and the bytes then pass through the
compressor on their way to the backend.

The free-space check counts the bytes that will be stored. A compressed file is checked once its stored
size is known; the early check on the declared size is skipped for it, because that size says little about
what the file will take.

F21 skips the write when the same content is stored already. A compressed file is the exception: bytes
stored again replace it, as long as it is in the backend that takes new files. This is what repairs a
damaged file (section 6).

## 4. Reading a file

The bytes say what they are. Reading a file of a compressible kind looks at its first four bytes: the zstd
frame magic means unpack, anything else means plain. No accepted file starts with that magic, since gcode
starts like gcode, pictures with their signatures, and configuration files are valid UTF-8.

The row cannot decide this, because readers hold a row for a while. A reader that took a row before a repack
would otherwise misread the file after it. The same check covers a database dump that is older than the
volume, and a crash between replacing the bytes and updating the row. The row only feeds statistics and the
repack list.

A range of a compressed file is served by unpacking from the start and dropping the bytes before it. Nobody
needs this to be fast: the web app and the printers read whole files.

nginx cannot unpack zstd, so a compressed file is always sent by the server, whatever `PB_FILES_ACCEL_PREFIX`
says. `sendStored` keeps `Content-Length`, `ETag` and `Range` based on the plain file. Downloads of gcode are
rare, and pictures still go through nginx.

nginx opens a file only after the server's answer reaches it, so a repack that packed a plain file right after
it was handed to nginx would leave nginx compressed bytes on that path (F116). The store notes when it hands a
plain file to nginx; a repack that packs the file waits until nginx had ten seconds to open it, and handing a
file out and replacing its bytes take turns. A download asked for during that wait waits too, at most once per
file and run.

## 5. Repack

Repack brings the stored gcode files in line with the settings: compressed at the set level when the switch
is on, plain when it is off. A file counts as out of line when its `zstd_level` differs from that target.

The Compression section shows how many files that is and their plain size, for example "34 files, 958 MiB",
in a card of its own under the Save button. The "Repack" button is active only when that number is above
zero, and it follows the saved settings. When the switch is off the card also says how much more disk
unpacking will take.

Pressing the button starts a background job:

- It takes the list of files and the target at the start. A settings change during the run does not change
  either; what the run left out is shown afterwards as still to repack.
- It works on one file at a time, in the backend that already holds it.
- The card shows files and bytes done, the time left and a "Cancel" button. The time left comes from the
  bytes done so far and the time they took.
- "Cancel" stops after the current file. Files done stay as they are.
- A server restart ends the run too, without waiting for the current file, which stays as it was. Nothing about a run is stored: the count recomputes from the
  rows, so pressing the button again continues.

Each file is replaced atomically. The job writes the new bytes to a temporary place, checks that unpacking
them gives the file's `sha256`, and only then replaces the old bytes and updates the row, under the lock of
that hash. An interrupted run leaves every file whole, in its old form or its new one.

A file that fails the check stays as it is and counts as failed. The run goes on, and the card says how many
failed. A file that was deleted during the run is skipped and is no failure. When free space would drop below
`fileReserveMiB`, the run stops and says so; this happens mostly when unpacking.

`settings.manage` starts and cancels a run, and the farm settings page needs it too. Through the API anyone
signed in reads the count and the progress.

## 6. Damaged files

A flipped byte in plain gcode spoils a line. In a compressed file it spoils everything after it, but the
frame's checksum notices. A read that fails this way raises a new error, `file_damaged` (410), next to
`file_missing` in F21 section 7. An upload to a printer stops with it and is not retried, and the message
tells the person to upload the file again. Uploading the same bytes again repairs the file (section 3).

There is still no sweep of the disk. Damage shows up when a file is read, as F21 decided.

## 7. Going back

An older version of the manager cannot read compressed files. Moonraker's checksum would refuse what it
sends, but the file is useless to it. To go back: turn the switch off, press "Repack", wait for it to finish,
then downgrade. The migration's `down` refuses while any row has a `zstd_level`, and its message says this.

## 8. Documentation

- `docs/deployment/file-storage.md` describes the settings, Repack, the exception for nginx and the way back.
- A new page, `docs/deployment/raspberry-pi.md`, collects the advice for a Raspberry Pi: the arm64 images,
  the volume and the database on an SSD, and `gcodeCompressLevel` at 9.
- `docs/api/events.md` describes the new event.

## 9. Left out

- Sending compressed files to printers. It waits for the printer agent ({12.4bh}).
- Showing the space saved. `FileStore.stats` counts stored bytes, which the health page will read.
- `Content-Encoding: zstd` for browsers that accept it.

## 10. Tests

- A gcode file comes back from `open` byte for byte, with `sha256` and `size_bytes` of the plain file and a
  smaller `stored_bytes`.
- With the switch off a new file is plain and `stored_bytes` equals `size_bytes`.
- Pictures and configuration files are never compressed.
- A file that fits the disk only once compressed is stored.
- A row that says plain over compressed bytes, and the reverse, still reads correctly.
- A range of a compressed file gives the same bytes as the range of the plain file.
- A compressed file answers without `X-Accel-Redirect` when the prefix is set.
- A flipped byte gives `file_damaged`, and storing the bytes again repairs the file.
- Repack compresses, recompresses at another level and unpacks; a failed check leaves the old bytes.
- A reader that holds a row from before a repack reads the file correctly.
- Repack stops at the reserve, leaves nothing in `tmp/` and reports the stop.
- Cancelling stops after the current file, and a second start during a run is refused.
- Memory stays flat for a large compressed upload and download.
