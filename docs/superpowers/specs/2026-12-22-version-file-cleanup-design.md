# Cleanup of old plate version files

Status: built. Backlog item 12.4ba of the main design. Written without a design interview: the owner set
the rule, section 5 lists what was decided alone.

## 1. Goal

Every re-slice adds a plate version, and the farm keeps the sliced file of each one for good, and its slicer
project when it has one. A farm that re-slices often fills its disk with files nobody will print. The farm
can let the files of old versions go by itself, and it says how much space that frees before anyone switches
it on.

## 2. The rule

A cleanup deletes the sliced file and the slicer project of a version when all of these are true:

- the plate has at least `versionFilesKeep` newer versions (3 by default);
- nobody printed it for `versionFilesKeepDays` days (90 by default); a version that never printed counts
  from the day it was made;
- it is neither the current version nor the one a person marked as current;
- no print of it is open or waits to be cleared, and no send of it to a printer is unfinished.

A queue row holds plates and prints their current version, so a queued file is always kept.

Say Wand handles x4 has versions 1 to 6, version 6 is current and Ginger printed version 2 last week. The
newest three (4, 5 and 6) stay, version 2 stays for its print, and versions 1 and 3 lose their files.

## 3. What goes and what stays

The original, the marked copy and the slicer project go, with what the farm read from the project. The
version keeps its number, counts, slots, slicer settings, picture and print history. It cannot print again,
the farm has nothing left to make it from, and its row on the plate page says "File deleted on" and the
date. Copies already on printers stay; keeping space free there is a setting of its own.

`plate_versions.files_deleted_at` marks it, as it already does for files a person deleted, so there is no
migration. Deleting such a version later still removes its picture.

A version whose sliced files went earlier, by a person or by a cleanup, loses its project by the same rule
and keeps the day it was marked with. A project a person added after that day counts from the day it was
added, or the next hourly check would delete what they just sent. A version that never had a sliced file is
left alone.

## 4. How it runs

The settings `versionFilesCleanup` (`off` by default), `versionFilesKeep` (1 to 50) and
`versionFilesKeepDays` (1 to 3650) live in Farm settings, Files, Old versions. With the switch on, the
hourly file cleanup applies the rule before it deletes unused bytes. Each plate is locked while its
versions are checked again and marked, so a version made current meanwhile is kept.

`GET /api/files/version-cleanup?keep=3&days=90` answers how many versions of how many plates the rule would
take now and the bytes that would leave the storage, projects included. A file another version or an upload
also uses frees nothing and is not counted. The page asks with the numbers on screen, so the answer follows
them before they are saved.

## 5. Decided alone

- Both limits must be passed, not one of them: the main design says "or", the brief says "keep the newest
  three and drop files nobody printed for 90 days". The careful reading deletes less.
- The slicer project stayed at first, as the one file a person could make the version again from. The owner
  decided on 22 December 2026 that it goes too; the settings text says so.
- There is no "Clean up now" button; the next hourly check does it.
- The page does not tell a file the cleanup removed from one a person deleted. A person now deletes the
  whole version, which then leaves the list.
