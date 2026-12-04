# Renaming a part that failed once

Logged on 5 November 2026 as B10; closed on 5 December 2026 when it could not be reproduced.

## What it was

On the farm's preview server the owner could not rename a part, once. The session that built the part page
could not make it fail then: the **Name** field with **Save name** sat in the right column under the
picture, and the request to rename answered 200. The guess was that the field was hard to find, since the
plate page has **Rename** next to its title and the part page has none.

## How it was checked

On 5 December 2026, on the documentation farm (its own server and database, simulated printers), a real
Chromium opened the part "Handle", selected its name with the keyboard, typed a new one, pressed **Save
name** and reloaded the page. The new name showed in the title and stayed after the reload, on a computer
screen and on a phone, in English and in Ukrainian. The server's tests (`packages/api/src/routes/parts.test.ts`)
and the page's test (`packages/web/src/features/production/Catalog.test.tsx`) cover the same path.

## Why it went

It did not happen again in a month of use, and the path works end to end. **Save name** still shows only
once the name differs from the saved one, so a person who looks for a button before typing sees none.

## What replaced it

Nothing. If renaming a part fails again, note the screen size, the language, the old and the new name and
any message under the field, and check whether the new name is taken by another part.
