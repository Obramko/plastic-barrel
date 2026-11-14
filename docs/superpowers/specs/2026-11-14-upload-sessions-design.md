# Uploads in parts: design

Status: designed on 2026-11-14 for backlog F84. Amends section 4 of the file storage design
(`2026-10-30-file-storage-design.md`) and M2b spec 2.1 (browser uploads). Values nobody ruled on are
marked **[default]**.

## Why

The farm runs behind a Cloudflare tunnel. Cloudflare refuses a request body over 100 MB on its Free and Pro
plans (200 MB on Business, 500 MB on Enterprise), before the request reaches nginx. A large gcode file
cannot be uploaded through the web app, and a farm backup archive of several gigabytes (F123) never could.
A request that takes the tunnel more than 100 seconds to answer also fails, with 524, even when its body
fits.

The fix is an upload session: the client sends the file in parts of a few megabytes, each its own request,
and then asks the server to use the bytes. Whatever reads the finished file does that in the background,
and the client asks for the answer, so no request lasts long.

## 1. What uses it

| Upload | Before | Now |
|---|---|---|
| Gcode from the web app (Files, "Upload a file", drop) | one request | a file up to one part's size: one request, as before. A larger one: a session |
| Gcode through the API (`POST /api/uploads`) | one request | unchanged; a client that needs larger files uses a session (`POST /api/uploads/sessions`) |
| Gcode from a slicer (`/slicer/<address>/api/files/local`) | one request | unchanged, see section 6 |
| Pictures (printers, models, parts) | one request | unchanged: 5 MB at most |
| Files imported from a printer | the server reads them | unchanged: nothing crosses the tunnel |
| Farm backup archive (F123, not built) | none | will open its own session, see section 7 |

## 2. A session

A session is the bytes of one file on their way in, kept in `tmp/sessions/<id>` under `PB_FILES_DIR`, and
a record in the server's memory: who opened it, what for, its declared size, how far it has come, and
what became of it.

1. The consumer's route opens it. `POST /api/uploads/sessions` with `{ name, sizeBytes, source }` checks
   the caller's `files.upload`, the size against the farm's `gcodeMaxMiB` (413 `file_too_large`) and the
   room on the disk (507 `storage_full`), and answers 201 with the session.
2. The client sends the parts in order: `PATCH /api/upload-sessions/<id>?offset=<n>` with the raw bytes
   (`application/octet-stream`). The server appends them and answers the new offset. A part that does
   not start at the session's offset gets 409 `wrong_offset` with the right offset in the answer; bytes
   past the declared size get 413 `past_declared_size` and end the session.
3. Once the head of the file has arrived (the first 4 KiB of gcode), the server checks it the way a
   single upload is checked. A binary gcode, a 3MF project or anything that is not gcode ends the session
   at once with 415 and the usual code, instead of after the last byte.
4. With every byte in, the client calls `POST /api/upload-sessions/<id>/finish`. The server answers 202
   and hands the bytes to the consumer in the background. For gcode that is what a single upload does:
   store the file under the gcode rules, read it, and make an upload or a version.
5. The client asks `GET /api/upload-sessions/<id>` every second until the state is `done`, with the
   consumer's answer in `result` (for gcode the body `POST /api/uploads` answers), or `failed`, with an
   error code, message and the HTTP status a single upload would have answered.

The staged bytes are deleted when the consumer is done with them, whatever came of it.

## 3. Values

| Value | Setting | Why |
|---|---|---|
| Part size | 8 MiB **[default]**, told to the client when the session opens | far under Cloudflare's 100 MB; one part takes a few seconds on a slow uplink, so the progress moves and a broken part loses little |
| A session nobody touches | ends after 1 hour **[default]**, its bytes deleted | long enough for a laptop that lost Wi-Fi; a reload of the page starts again anyway (section 5) |
| Room on the disk | free space minus the declared size of every open session must stay above `fileReserveMiB` | two large uploads at once cannot fill the disk between them |
| Sessions per person | no limit | only people with `files.upload` can open them, and the room check bounds the disk |

The part size is the client's to choose: the server takes a part of any size and only tells the size it
suggests. Clients that are not behind a proxy may send bigger parts.

## 4. Who may do what

Every session request carries the usual cookie or token. A session belongs to the account that opened it;
another account gets 404 for it, as if it did not exist. Each part and the finish check again that the
account still has the permission the consumer named when it opened the session, so a person whose role
changed mid-upload cannot finish it.

## 5. Resume after a broken link

The web app sends one part at a time. When a part fails for the network or a 5xx, it waits (1, 2, 4, 8,
then every 15 seconds, up to 10 tries in a row **[default]**), reads the offset with `GET` and goes on
from there. Bytes of a broken part that reached the server stay, so nothing is sent twice.

A new part for a session that is still writing an earlier one stops the earlier one first: a client whose
link broke mid-part often retries before the server notices the old request is dead.

Sessions live in memory and their bytes in `tmp/`, which the server empties when it starts (file storage
design, section 9). A restart of the server ends every session; the client then gets 404 and the web app
says the file has to be sent again. Restarts happen on upgrades, which the owner starts, so this is rare
enough. Keeping sessions across a restart would need a table and a folder outside `tmp/` that the farm
backup leaves out; it is in the backlog. So is resuming after the page is reloaded: the API allows it
(a client that kept the session id reads its offset), the web app does not remember sessions yet.

## 6. Slicers cannot use it

OrcaSlicer, PrusaSlicer, SuperSlicer and Bambu Studio send a file to an OctoPrint address in one
multipart request, and nothing in that protocol splits it. The farm cannot change what the slicer
sends, so a gcode over 100 MB from a slicer through the tunnel fails at Cloudflare with 413, before it
reaches the farm. What works:

- the slicer sends to the farm's address on the local network, which does not go through the tunnel;
- a paid Cloudflare plan with a larger limit;
- upload the file through the web app, which sends it in parts.

Most gcode is far under 100 MB, so the slicer address stays as it is.

## 7. For other consumers (F123)

The session code knows nothing about gcode. A consumer opens a session with:

- the owner account and the permission each part must still have;
- the declared size, which the consumer has already checked against its own limit;
- optionally, how many leading bytes it needs and a check of them;
- what to do with the finished bytes: a function that gets a stream of them and returns a JSON answer,
  or throws a `FileStorageError` or an error with an HTTP status and a code.

A farm backup import will open its session at its own route, under its own permission and size limit, and
read the archive as a stream in its finish function. Gigabytes fit: nothing holds a part or the file in
memory, the size is a JavaScript number (safe up to 8 PiB), and the room check counts the whole archive
before the first byte.

## 8. Not done

- Sessions that survive a restart of the server.
- Resuming in the web app after a reload.
- Sending several parts at once.
- Warning in the slicer address dialog that files over 100 MB need the local address.
