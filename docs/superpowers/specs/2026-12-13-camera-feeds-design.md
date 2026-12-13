# Cameras in other apps: design

Status: designed with the owner on 2026-12-13. It extends the camera light design
(`2026-10-31-camera-light-design.md`) and the camera proxy (main design 4.9.6). ADR 0023 records the one
change to an accepted rule: the farm now writes a camera entry of its own into a printer's Moonraker.

Values the owner did not rule on are marked **[call]** and listed in section 11.

## 1. Why

The farm switches a camera's light on while someone watches the camera through the manager, and off
otherwise. A farm that sets "who controls the light" to "enforced by the manager" checks every 30 seconds
and switches off any light nobody holds. It does that so a printer whose firmware lights up at the start
of a print does not light the room at night.

Fluidd, Mobileraker and other apps read a camera straight from the printer, through the URLs in
Moonraker's webcam list. The farm cannot see those viewers, so with an enforced light it switches off,
within 30 seconds, any light the owner turns on in such an app. Watching a print in Fluidd or Mobileraker
is impossible in practice.

This design lets those apps watch a camera through the farm. The farm relays the stream and holds the
camera's light for as long as the stream is open. The apps send no sign-in, so the credential goes into
the URL.

## 2. What the owner sees

Example. The farm has four cats: Mittens, Whiskers, Tom and Felix. Mittens has one camera, `Cam`;
Whiskers has two, `Cam` and `Toolhead`.

In the farm settings, on the **Lights** tab, a new section **Cameras in other apps** lists every camera
of every printer:

```
Cameras in other apps                                     [Turn on for all]
Fluidd, Mobileraker and other apps can show these cameras through the farm.
The light stays on while one of them shows the camera.

Mittens · Cam            On                                [Turn off]
Whiskers · Cam           On                                [Turn off]
Whiskers · Toolhead      Off                               [Turn on]
Tom · Cam                Waiting for the printer           [Turn off]
Felix · Cam              Not MJPEG, cannot be relayed
```

The owner presses **Turn on** for Whiskers · Toolhead. The farm creates a key for that camera and writes a
new entry, `Toolhead (farm)`, into Whiskers's Moonraker webcam list, with stream and snapshot URLs on the
farm that carry the key. It also makes that entry the camera Fluidd shows on Whiskers. The direct entry,
`Toolhead`, stays as it was.

The owner opens Fluidd on Whiskers and sees `Toolhead (farm)`. The light comes on. The owner closes the
tab, and ten seconds later the light goes off. In Mobileraker the owner picks `Toolhead (farm)` once on
the phone; Mobileraker keeps that choice on the phone and the farm cannot set it.

**Turn off** destroys the key, so the URL stops working at once, removes the entry from Moonraker and,
if Fluidd shows that entry, switches Fluidd back to the direct camera, `Toolhead`.

## 3. The URL and the key

- Each camera turned on gets its own key **(owner)**. A key lets its holder watch that one camera, its
  stream and its picture, and nothing else. A key seen in one printer's Fluidd opens no other camera, no
  printer list and no API.
- The URLs are `<public address>/api/camera-feeds/<key>/stream` and
  `<public address>/api/camera-feeds/<key>/snapshot`. The public address is the farm setting `publicUrl`.
  Without it the section says "Set the farm's public address first" and its buttons are disabled.
- A key is 32 random bytes, base64url, so it cannot be guessed and needs no rate limit. An unknown key
  answers 404 with no detail.
- The key is stored in the farm's database as it is, not as a hash **[call]**. It already sits in clear
  text in the printer's Moonraker, readable by anyone with Fluidd access, and the farm needs the value to
  rewrite the entry when the public address changes (section 6).
- Both routes answer with `Access-Control-Allow-Origin: *` **[call]**. Fluidd loads an MJPEG stream with
  `fetch` from a worker on the printer's own address, which the browser treats as another site. The routes
  read no cookie, so allowing any site opens nothing beyond what the key already allows.
- Both answer `Cache-Control: no-store`, like the proxy routes.

## 4. The stream and the light

- The stream route relays the camera through the existing camera proxy, so every viewer, in the manager
  or in an outside app, shares one connection to the camera.
- While the connection is open the farm holds a lease of the server on the camera's lights, with the
  purpose `camera_feed`, renewed every 15 seconds and given back when the connection closes. After that
  the usual off grace (10 seconds) applies. Each open connection holds its own lease.
- There is no time limit and no idle limit **(owner)**. The farm cannot tell whether a person still looks
  at an outside app. Fluidd stops its stream when its tab is hidden, which ends the lease. A Fluidd left
  open on a visible screen keeps the light on, which the owner accepted.
- The lease follows the printer's settings, as the server's own pictures do: `lightAuto`, the turn-on
  delay, the level. There is no person behind a key, so no user level applies **[call]**.
- The snapshot route takes the picture through `withCameraLight`: the light comes on, the farm waits the
  turn-on delay, takes the picture through the proxy and gives the lease back **[call]**. A dark picture
  is still sent when the light fails (camera light spec, section 9).
- A camera whose stream is not MJPEG cannot be relayed. The list shows it as "Not MJPEG, cannot be
  relayed" with no button.

## 5. What the farm writes into the printer

The farm writes through the printer's Moonraker, and the write guard allows only these calls:

| Call | Allowed when |
|---|---|
| `server.webcams.post_item` | the entry's `stream_url` and `snapshot_url` point at `/api/camera-feeds/`; with a `uid` only for an entry that is the farm's (section 7) |
| `server.webcams.delete_item` | the `uid` names an entry that is the farm's (section 7) |
| `server.database.get_item` | namespace `fluidd`, key `webcams.activeWebcam` |
| `server.database.post_item` | namespace `fluidd`, key `webcams.activeWebcam`, a string value |

The entry. Name `<camera> (farm)`, service `mjpegstreamer`, `enabled: true`, the farm's stream and snapshot
URLs, and the rotation, flips and aspect ratio of the camera it relays. Fluidd and Mobileraker both play
`mjpegstreamer`.

Fluidd's camera. Fluidd keeps the camera it shows on a printer in Moonraker's database, namespace `fluidd`,
key `webcams.activeWebcam`, as an entry's `uid` or `all` (every camera at once). The value is one per
printer, shared by everyone who opens Fluidd on it. The farm swaps a camera for its twin and touches
nothing else **[call]**:

- When the farm adds `Toolhead (farm)` and Fluidd shows the direct `Toolhead`, the farm makes it show
  `Toolhead (farm)`. When Fluidd shows `all` or another camera, the farm leaves it; with `all` the farm's
  entry appears among the others.
- When the farm removes `Toolhead (farm)` and Fluidd shows it, the farm makes it show the direct `Toolhead`,
  or `all` when that camera is gone. When Fluidd shows anything else, the farm leaves it.

So the farm keeps no earlier value, and two feeds of one printer turned off in any order leave Fluidd on a
camera that exists. A printer without Fluidd's value (no Fluidd, or a Fluidd that never chose) is left
alone.

The farm never changes or removes an entry it did not write. A webcam from `moonraker.conf` cannot be
changed through the API anyway.

## 6. Keeping the entries right

The farm stores one feed per printer and camera name: the key, whether it was written, the entry's
`uid` and the last failure.

- A printer that is offline when the owner presses **Turn on** shows "Waiting for the printer". The farm
  writes the entry when the printer connects.
- **Turn off** on an offline printer destroys the key at once, so the URL stops working, and keeps the
  feed as "Removing when the printer is back" with the entry's `uid`. The farm removes the entry when the
  printer connects and then forgets the feed **[call]**.
- When `publicUrl` changes, the farm rewrites the URLs of every entry it wrote with the new address and
  the same key, now for printers online and on connect for the others **[call]**. It changes only the two
  URLs; the rest of the entry stays as it is on the printer.
- The farm writes the entry's name, rotation, flips and aspect ratio once, on **Turn on**. A person may
  then rename, rotate or disable the entry in Fluidd; the farm keeps those changes and still knows the
  entry by its URL **[call]**. A later change of the direct camera's rotation is not copied; **Turn off**
  and **Turn on** copy it again.
- An entry removed by hand on the printer (in Fluidd's camera settings) shows "Removed on the printer"
  with **Turn on** to write it again. The farm does not put it back by itself **[call]**: someone removed it
  on purpose.
- When the camera it relays disappears or is renamed on the printer, the feed shows "Camera is gone" with
  **Turn off**. Its URL answers 404 meanwhile.
- A write that fails keeps the feed in its state and shows "Could not write to the printer" with the
  reason for `lights.manage`. The owner presses the button again; there is no retry loop **[call]**.
- A printer removed from the farm takes its feeds with it. Its entries stay on the printer, since the farm
  can no longer reach it, and their URLs stop working.

The status of a feed comes from the printer's webcam list as the farm last read it (Moonraker announces
changes with `notify_webcams_changed`), so the list is current without polling.

## 7. The farm's own entries in its camera list

The farm reads each printer's cameras from the same webcam list, so it would find its own entries there.
An entry whose stream or snapshot URL has a path starting with `/api/camera-feeds/`, on any host, is a
farm entry. The adapter reports such entries apart from the cameras, with their `uid`, name and key. They
never become cameras in the manager: no camera box, no lease, no proxy, so the farm never relays itself.
Recognising the path rather than the host also covers a farm reached by several addresses.

A farm entry whose key this farm holds is the farm's. One whose key it does not hold is a leftover: from
a printer that was removed from the farm and added back, from a restored backup, or from another farm
that reaches the same printer. Its URL does not work here. The list shows leftovers under their printer
as "Old farm entry, does not work" with **Remove**, which deletes that entry and nothing else
**[call]**. **Turn on** for a camera whose leftover has the same name, `Toolhead (farm)`, writes over that
leftover through its `uid` instead of adding a second entry with the same name **[call]**. The farm never
removes a leftover by itself, since it may belong to another farm.

## 8. Permissions

- The section, its list and its buttons need `lights.manage` **[call]**: they decide what the farm writes
  into printers, and `lights.manage` is already restricted because it chooses addresses the server calls.
- The stream and snapshot routes are public; the key is the permission. They are not kiosk routes and
  read no session.

## 9. API and data

- `GET /api/camera-feeds`: every camera of every printer with its feed status. `lights.manage`.
- `PUT /api/camera-feeds/{printerId}/{camera}`: turn on (create the key, write the entry). `lights.manage`.
- `DELETE /api/camera-feeds/{printerId}/{camera}`: turn off. `lights.manage`.
- `POST /api/camera-feeds/turn-on-all`: turn on every MJPEG camera that is off. `lights.manage`.
- `DELETE /api/printers/{printerId}/farm-webcams/{uid}`: remove a leftover farm entry (section 7).
  `lights.manage`.
- `GET /api/camera-feeds/{key}/stream` and `GET /api/camera-feeds/{key}/snapshot`: public, as in sections
  3 and 4.
- A feed status change goes out on the event stream, so the list updates by itself.
- A table `camera_feeds` with the printer (deleted with it), the camera name, the key (empty while the
  feed waits to be removed), the entry's `uid`, its state (waiting to be written, written, waiting to be
  removed), the last failure and who turned it on when. Every
  column gets its description in the migration, and `docs/schema.md` is regenerated.
- The simulator answers the webcam and database calls above, so the screenshots and tests can run
  against it.

## 10. Effect on other documents

- ADR 0023: the farm writes its own camera entries and Fluidd's chosen camera into Moonraker, and nothing
  else. The camera light spec, section 6, says the manager never changes a printer's configuration; it gets
  a pointer to ADR 0023.
- `docs/user/`: a page on cameras in Fluidd and Mobileraker, in English and Ukrainian, with a screenshot of
  the new section.
- `docs/api/permissions.md` and the OpenAPI document get the new routes.

## 11. Calls made without the owner

1. The key is stored as it is, not hashed (section 3).
2. `Access-Control-Allow-Origin: *` on the two public routes (section 3).
3. The stream lease follows the printer's settings, with no user level (section 4).
4. The snapshot route lights the camera through `withCameraLight` (section 4).
5. A changed public address rewrites the entries (section 6).
6. An entry removed on the printer is not put back by itself (section 6).
7. A failed write is not retried; the owner presses the button again (section 6).
8. The section needs `lights.manage` (section 8).
9. Fluidd's camera is swapped between a camera and its twin only; `all` and other choices are left alone
   (section 5).
10. Turn off on an offline printer kills the key at once and removes the entry when the printer is back
    (section 6).
11. The farm writes the entry's name, rotation, flips and aspect ratio only on Turn on, and keeps a
    person's later changes to them (section 6).
12. A farm entry with a key this farm does not hold is a leftover, listed with Remove; Turn on writes
    over a leftover of the same name (section 7).

## 12. Not in this version

- Cameras that are not MJPEG (WebRTC and others).
- Choosing the camera in Mobileraker for the owner: Mobileraker keeps the choice on the phone.
- A time limit on a stream's light; the owner chose none.
