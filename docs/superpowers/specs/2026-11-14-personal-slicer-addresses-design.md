# Personal slicer addresses

Status: accepted by the owner on 2026-11-14. Changes M2b spec 2.6 and {4.6.2} of the farm manager design.

## Why

A printer profile has one slicer address and one key, and everyone pastes the same pair into their slicer.
A file that comes through it records no sender, so the farm cannot tell who sent which file. Each person
gets their own address and key, and every file that comes through it is recorded as theirs.

## What changes for people

The running example: printers Luna, Mittens and Tiger share the profile "Cat Tower 0.4"; Whiskers and
Ginger are two people with `files.upload`.

1. The screens stay as they are. A profile's row in **Printer models** keeps "Set up a slicer address",
   "Show the address" and "Replace the key…", but these now act on the address of the person who presses
   them. Whiskers presses "Set up a slicer address" next to "Cat Tower 0.4" and gets an address and a key
   of their own; Ginger presses the same button and gets another pair. Nobody sees another person's
   address or replaces their key.
2. An address belongs to one person and one profile. Whiskers, who slices for "Cat Tower 0.4" and
   "Kitten Mini 0.6", has two addresses with a key each.
3. Anyone with `files.upload` may have addresses. **Printer models** appears in the menu for people with
   `files.upload` and `printers.view`, not only for `printers.manage`. Without `printers.manage` the page
   is read-only: no adding, changing or deleting models and profiles, no import, no pictures. Only the
   slicer address block on each profile row can be used.
4. A file that comes through Whiskers's address is recorded as sent by Whiskers, as a browser upload
   records its sender. Under **Files that need attention** its line reads "From the slicer, through the
   Cat Tower 0.4 address, by whiskers, 26 Oct 03:50". The notification about it also goes to Whiskers.
5. The plate page's **Versions** table gets a column **Sent by**: the username of the person who sent
   the file a version was made from, for every source (browser, API, slicer, printer import). A version
   whose file has no known sender shows "—": versions made before this change, versions from a shared
   slicer key, and files from a deleted account.

## Decisions

- **Old addresses stop working.** The migration deletes every slicer address. After the release each
  person sets up their own; until then their slicer gets 403 `invalid_slicer_key`. Uploads that came
  through a deleted address keep their file and their profile; they simply lose the link to the address.
- **`slicer.keys` goes away.** It meant "manage the shared keys", which no longer exist. The migration
  removes it from every role and every API token, and it leaves the permission list.
- **An address dies with its owner's right to it.** Deleting the account deletes its addresses. An
  address whose owner no longer holds `files.upload` (a role changed) answers 403 like a wrong key, and
  works again if the permission comes back.
- **A key is a secret.** It is 32 random bytes, shown once when made or replaced, and stored only as its
  SHA-256, as before. It travels in the `X-Api-Key` header, which the server log does not write. The
  address part (the segment) is not secret on its own.

## Approaches considered

- **An owner on the existing address (chosen).** `slicer_endpoints` gains `user_id`; one address per
  person and profile instead of one per profile. The upload route, the profile row and the screens stay;
  only who an address belongs to changes.
- **One personal key for every profile.** Shared profile addresses, one key per person shown in **Your
  account**. One key to copy, but a new place in the interface, which the owner did not want.
- **The personal API tokens of Your account as slicer keys.** Already per person and hashed, but the
  address would stay shared and the key would come from another screen.

## Server

- `slicer_endpoints.user_id` references `users`, on delete cascade; unique `(printer_profile_id,
  user_id)` replaces unique `printer_profile_id`.
- `/api/slicer-endpoints` needs `files.upload` and sees only the caller's own addresses: the list holds
  only theirs; creating one for a profile where they have one answers 409 `slicer_endpoint_exists`;
  replacing the key of or deleting another person's address answers 404, as for one that does not exist.
- `GET /api/printer-profiles` gives `slicerEndpoint` (the caller's own address, or null) to a principal
  with `files.upload`, and leaves it out for everyone else.
- The slicer routes (`/slicer/<segment>/api/version`, `/slicer/<segment>/api/files/local`) find the
  address by segment and key, then check that its owner holds `files.upload`; otherwise 403. The upload is
  stored with `sent_by` set to the owner.
- A plate version in the API gains `sentByName`: the username of the sender of the upload that became
  the version, or null.

## Left to the builder

The exact wording of the new strings, following the existing catalog; how the read-only page hides its
buttons.
