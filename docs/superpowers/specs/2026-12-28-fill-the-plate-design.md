# Fill the plate

Status: approved by the owner on 28 December 2026, and being built. Another agent read it as a builder before that,
and sections 5 and 6 changed after its questions. Section 13 lists what the session decided by itself.

A person slices one bracket in OrcaSlicer and sends it to the farm. On the farm they press **Fill the bed**, tick 1,
5, 10, 20 and "As many as fit", pick two printer profiles and get two projects. The one for the 230 mm bed has beds
with 1, 5, 10, 20 and 23 brackets, the one for the 180 mm bed has 1, 5, 10 and 14. They slice the projects in
OrcaSlicer and send the beds, and each lands on a farm plate of its own.

## 1. Why

Filling a bed by hand takes a person minutes per part and printer, and OrcaSlicer's own arrange places parts by simple
outlines and leaves gaps. The farm already keeps the project of a plate version and knows every profile's bed, so it
can do this for all printers at once.

Goals:

- one page from a sliced part to ready projects for several printer profiles;
- about as many copies as platenest finds in a minute-long search, in less time;
- the arranging code is a library with no tie to plastic-barrel, so it can go to platenest's author or be published.

Not goals: slicing on the farm, choosing print settings for a person, filling several beds with one large order.

It fails if a project loses something the person set on the part (painted supports, a modifier, four walls), brings
along settings nobody chose, or if parts on a bed touch.

## 2. The way through

1. The plate page has **Fill the bed** for a plate whose shown version has a slicer project with a matched plate. It
   is off with the reason otherwise: "This version has no slicer project."
   A part's page has the same button (owner, after the first release: "print this part" starts from the part). It
   opens the page for a plate that gives the part, see 2.4.
2. The page `/plates/<id>/fill` opens. It shows the parts on the bed, the counts, the printers, and what to do at the
   end. Layouts appear as they are found.
3. The person presses the one brass button and gets the projects. With the first choice the farm plates exist too.

Pictures: `docs/design/fill-the-plate/`.

### 2.1 Parts and sets

With one kind of part on the bed there is nothing to ask. With several each has a checkbox, all ticked at first
(owner, after the first release: one of two parts could not be had without a plate for the other). A part that is not
ticked is not searched for and gets no bed, project or plate. The checkbox is the only way to leave a part out. With
none ticked the page says so and the download is off. Ticking a part again brings back what was found for it.

**How to fill** (owner):

- **Together, in sets** (default). The bed is one set: a wand handle and three clips. ×5 is five handles and fifteen
  clips. The number of each part in a set starts as it is on the bed and can be changed, from 1. A set is never placed
  in part, even when a few more clips would fit.
- **Each on its own.** Every ticked kind of part gets projects of its own: four parts and two printers give eight
  projects.

Two copies are the same kind when they are instances of one object, or objects with equal meshes, transforms and
settings.

**The names of the parts** (owner, after the first release) can be changed right there, also when the source has only
one part. A part starts with its name on the farm, or its object's name when the farm does not know it. What the page
shows is what the project carries: the objects, the beds, the file, the plates and the archive.

- **Take the name from the catalog** (owner) under a field brings the farm's name of the part back. It is there only
  when the farm knows the part and the field holds something else. With two or more such parts one button does it for
  all ticked ones.
- The names are for the project (owner). A part of the farm keeps its own name. A part the farm does not know yet gets the new
  one when the first sent bed creates it.
- An empty name, or one without a letter or digit, gives the default back. A name has at most 100 characters, like that
  of a part, and line breaks and repeated spaces become one space.
- OrcaSlicer puts only a simplified name in the G-code. Two names that would look the same there get a number: "Clip"
  and "Clip 2". The number skips names that another part of the source or of the farm has.
- A name is not part of a search. Changing one starts nothing and loses nothing.

### 2.2 Counts

The counts are shared by all printers (owner). The page offers 1, 5, 10, 20 and **As many as fit**, all ticked, and
**Add a count** for any other number. A count that does not fit a printer is left out for it, and the page says so. A
count equal to the largest one gives one bed, not two. Each count is a bed of the project, named "Bracket ×5 – Cat
Tower 0.4".

**Names** (owner, after the first release: beds made from a plate named by hand carried its printer and count). A name
is put together from what is on the bed: the parts, the count and the printer profile. The name of the source plate is
not used and not parsed. A part goes by the name it has on the page (2.1). A set that is exactly one product takes the
product's name, any other the names of its parts: "Handle + 3 Clip", cut at 100 characters. The archive of several
projects has the names and the printers.

### 2.3 Printers

All profiles of the farm are listed with a checkbox, grouped by printer model (owner, after the first release: a
button that added a printer went unnoticed). The profile of the source is ticked, or those of the search on the
server. Only ticked profiles are searched for. A profile that is not ticked takes one line: its name and bed.

The model of the source comes first, then models with a profile that has a project, then the others, by name; the same
order holds within a model. Ticking a profile does not move it. A model with one profile has no heading, since the
profile's name says which model it is.

A ticked profile has:

- **Settings from** (owner): the plate version whose project gives the printer, filament and process settings. The
  list holds the profile's versions that have a project, newest first, and the newest is chosen. For the source's
  profile the source itself is chosen. **Without settings** is the last choice (section 5).
- its beds, with the counts under them, and the state of the search: "23 fit", or "14 fit, trying 15" with **Enough**;
- **Search more** once the search has ended, since a longer one may find another copy.

A profile without any project can be ticked too (owner, after the first release: the layout needs the size of the
printer, which the farm knows). Its project has no settings, and in place of the list a line says so: "No settings in
this project: choose the printer, filament and process in OrcaSlicer." Only a profile whose bed the farm does not know
cannot be ticked, with that reason. A version with fewer filaments than the part uses can be chosen and is then refused
with that reason: the list does not know a project's filaments before it is read. Versions of archived plates are left
out, except the source.

A copy or mirror profile has its own narrower bed. Counts are parts on that bed, and a line says that two heads print,
so one print gives twice as many.

### 2.4 What to do

Two choices (owner):

- **Create plates and download the projects.** The farm makes a plate for each bed that has none and remembers which
  bed of which project belongs to it.
- **Only download the projects.** Nothing changes on the farm.

One project downloads as a 3MF, several as one zip. The page then lists the projects with a download for each. Without
the right to make plates only the second choice is there.

**Parts in the project** (owner: instances misbehave in OrcaSlicer's window) is **Separate copies** by default, or
**Instances**. The device remembers it.

### 2.4 From a part

`/plates/<id>/fill?part=<id>` is the page for a person who came for one part.

- **Which plate.** Active plates whose shown version gives the part and has a project to take it from. Those with only
  this part come first, then the newest version. With more than one, **Take the part from** at the top of the page
  lists them.
- **What is laid out.** Only the part is ticked, one in a set, in "Together, in sets". The parts of the objects are
  those confirmed on the version. When none of them is the part, the page says so and begins with the plate as it is.
- **A search on the server.** One that lays out the part by itself is shown as it was left. Any other gives way to the
  part.
- Once the person changes the parts, the address loses `part`, so that a reload keeps their choice.
- Without such a plate the button is off with the reason: no plate gives the part, none has a project, or the farm
  cannot use the projects they have.

## 3. Where it computes

A farm setting, `fillComputeAt` (owner): **Let people choose** (default), **Always in the browser**, **Always on the
server**. It is in Farm settings, Files. With the default the page shows **Compute: In the browser | On the server**,
starting with the browser; the device remembers the last choice.

Moving a search that has begun goes on with it in the new place at once, with the layouts found so far (owner). The
page sends the server what the browser found, and pauses the server's job when the browser takes over. A search ended
with **Enough** stays ended.

**In the browser** a worker does everything. Closing the tab loses the search; leaving the page asks first.

**On the server** the request becomes a job:

- One job runs at a time, in a child process at the lowest CPU priority with a memory limit of its own, so a search
  cannot stop or slow the process that runs printers. Other jobs wait, and the page says "2 before yours".
- The page can be closed. Opening it again for the same plate shows the person's latest job. A finished job stays for
  seven days.
- The job holds the ticked parts only. The layouts of up to 30 projects that were taken out of it stay with it, for
  when they are asked for again. One part on its own is stored like a set of one, so the page opens with it in
  "Together, in sets".
- The job keeps the names of the parts. A request that changes nothing else is only stored: a running search goes on, a
  finished or interrupted one stays so, and a job for another plate is not ended. Before the page downloads a project it
  sends a name that the server does not have yet.
- The job keeps layouts, not files. A project is assembled from its layout when it is downloaded.
- A job that was running when the server stopped is shown as interrupted, with a button to start it again.

Both ways run the same code, and a layout looks the same whichever made it.

## 4. The library

The npm package [`platenest`](https://github.com/kainpl/platenest), which depends on nothing from plastic-barrel. The
TypeScript part and the module were written for this feature and went to its author; until version 0.4.0 the farm kept
a copy of them in `packages/nest`. What only the farm needs is in `packages/fill`, such as the brim around an outline.

| Part | What it does |
|---|---|
| outlines | a mesh seen from above, as polygons and as a bitmap |
| grid | copies in straight rows, turned by 0 or 90° |
| bitmap packer | finds free places on a bitmap; takes any bed, excluded areas and holes in parts |
| Sparrow module | WebAssembly; the densest results; a rectangular bed, outlines without holes |
| fill | runs the three and keeps the best |
| project | reads a slicer project 3MF and writes a new one |

It takes `now()` and a cancel signal from its caller, so the rule about reading the time holds.

### 4.1 Finding a layout

For each printer: the grid first, then the bitmap packer, then, on a rectangular bed without excluded areas, Sparrow
starting at one more than the best so far. It stops as soon as a count fits and tries the next. The search ends 30
seconds after the last better result, or after two minutes; a part that lies at an angle gets this twice (4.2).
**Search more** gives it another such run. For a fixed count the first method that fits wins, in that order, because a
grid is easier to clear than a puzzle. The finished group is moved to the middle of the bed in the project, or as near
to it as the excluded areas allow. That holds for a count taken out of a larger layout too. The farm's bed can be a
little smaller than the one in the project: from nine tenths of it in both directions the farm's bed lies in the middle
of the project's. A smaller one, such as half a bed of a copy mode, is where the farm says.

Every layout is checked on the exact outlines before it is shown: spacing, overlap, bed and excluded areas. One that
fails is dropped, whichever method made it.

### 4.2 Rules of a layout

- Parts turn by quarter turns only, from two poses: first turned so that the rectangle around the part is the
  smallest, then as the part lies in its project (owner, 2026-12-29). platenest does this with its `compact` option.
  The second pose is searched for more than the first one found, with its own 30 seconds without a better layout; the
  two together stop after four minutes. A pose that does not fit the bed is left out, and a part whose rectangle is
  within one percent of the smallest has one pose. All copies on a bed come from one pose, so the lines on their top
  surfaces stay alike; they can run at another angle to the part than on the source plate. Section 10 has the numbers.
- The spacing is 2 mm and can be changed from 0 to 50. It is kept in full between parts and in half to the bed's edge
  and excluded areas, as platenest does. When the chosen settings ask for a brim of a fixed kind, a part's outline
  grows by the brim width first. An automatic brim is not counted, and the page says so.
- A part higher than the profile allows, or larger than the bed, turns that printer off with the reason.

### 4.3 The Sparrow module

A small Rust crate in platenest's `rust/` around Sparrow (MIT) and jagua-rs (MPL-2.0), pinned to a revision, built
for `wasm32-wasip1`. It reads one JSON request, makes one attempt at a count and writes one JSON answer; the library
asks again for one copy more. A browser, Node and Python can all run the same file. The built module,
about 1 MB and 0.4 MB compressed, comes with the package: neither CI nor the image needs Rust. The web app loads it
only on this page.

The page's content security policy gets `'wasm-unsafe-eval'` in `script-src`. It lets the page compile WebAssembly
from its own origin; it does not allow `eval` or scripts from elsewhere.

### 4.4 Licence

platenest is AGPL-3.0-or-later, by Valeriy V. Pushkar. The package brings its licence, and its `LICENSES.txt` lists
Sparrow, jagua-rs and the other crates in the module with theirs. Both files are in the image with the package.

## 5. The project it writes

- The objects of the source are copied as they are: mesh, modifiers, painted supports and seams, colours, and the
  settings changed on the object. A bed adds copies of them, turned and moved, on top of the transform the part
  already had: objects of their own that show the same mesh file, or instances of one object. A mesh is in the file
  once either way: a project of 59 balls of yarn with 190,000 triangles each took 2.5 MB both ways.
- `project_settings.config` is the one of the chosen version, with two keys set: `print_order` to `best_of` (owner),
  so that each layer ends near where it began, and `print_sequence` to `by layer`, since by-object printing needs far
  more room.
- When the settings come from another version than the source and **its plate has the same part**, everything comes
  from there, with the settings, volumes' settings and layer heights of its object, and nothing from the source
  (owner, after the first release). The same part has the same mesh, by the number of triangles and the volume, or an
  object of the same name. When only the name is the same, the layer heights and the settings of volumes stay the
  source's, since they belong to a shape.
- When **that plate does not have the part**, the object keeps its own settings, and of the settings that describe a
  part (walls, top and bottom layers, infill, supports and brim) it brings those that a person changed in the source.
  They are the ones OrcaSlicer lists in `different_settings_to_system`. What only the presets of two printers differ
  in stays behind: the first release put ten such settings on a part, one of them about fuzzy skin. Speeds,
  temperatures, line widths and layer height come from the chosen version.
- The room a brim takes follows the settings the part gets.
- The objects get the names of 2.1, and so does the only volume of an object, as when a person renames it in
  OrcaSlicer. "The same part" above still compares the names of the source. When one object lies on the source's bed in
  two ways and the two get different names, the parts are written as separate copies: one object cannot have two names.
- The beds are named as in 2.2, and the file "Bracket Cat Tower 0.4.3mf", after the parts and the profile.

A bed that would print a prime tower, so several filaments with `enable_prime_tower` on, is refused with that reason:
the tower's size is known only after slicing. So is a spiral vase, which prints one object at a time.

### 5.1 A project without settings

It holds the layout for the bed the farm knows, and a person chooses the presets in OrcaSlicer. What OrcaSlicer 2.5.5
does with such a file was read in its source and then tried in its window:

- Without `project_settings.config` it loads "geometry data only": one unnamed bed with all parts in a heap. So the
  file must have one.
- Marked as a published project (`orca_published`) it keeps the beds and the person's own presets. But the project has
  no name then, so the farm would not know a sent bed, and when a printer with another bed size is chosen as it opens,
  the parts of the second bed and on stand on wrong beds.
- As an ordinary project whose settings are only the bed, it keeps the beds, their names, the positions and the name of
  the file, also after a printer is chosen. This is what the farm writes.

The settings in the file are `printable_area` and `printable_height` from the profile's bed, else the model's;
`nozzle_diameter` and `printer_variant` from the profile, without which OrcaSlicer takes the model's first nozzle; the
two keys every filled project gets, `print_order` and `print_sequence`; and a condition in
`compatible_machine_expression_group` that no printer meets. OrcaSlicer fills in the rest with its own defaults, among
them line widths of 0. The condition makes these fit no printer, so choosing a printer replaces the process and the
filament as well. Without it they stayed when the person had turned off "remember printer configuration". Until a
printer is chosen OrcaSlicer refuses to slice.

The bed of the chosen printer may differ from what the farm knows, by a few millimetres or by much. OrcaSlicer then puts
what stands on each bed in the middle of the new one, and finds it by the first instance of each object. Separate copies
keep their layout that way. Instances of one object spread over several beds all move with the first, so a project
without settings always has separate copies, and the page says so when **Instances** is chosen. The middle is wrong for
a copy or mirror profile when the chosen preset has the whole bed; the user documentation says to choose the preset with
the half.

What depended on the settings:

- **Brim**: only one that is set on the part itself is counted. Otherwise the page says that the slicer decides and to
  leave more space.
- **Several filaments** in one bed are refused: a prime tower may be printed, and its place is not known. Parts printed
  with one filament, whatever its number was, get the first of the project, which has one.
- **Spiral vase and printing by object** are the chosen process's matter, and OrcaSlicer says itself when a bed does
  not suit them.
- **The part** keeps what is set on the part, its volumes and its layer heights. What a person changed in the presets
  of the source stays behind.

Such a project never becomes the project of a version: a file linked by hand was sliced with settings the project does
not have.

The source project is limited as today, and to 512 MB unpacked. Archives are read with the bounds `project-zip.ts`
uses.

## 6. Plates on the farm

`POST /api/plates/fill` takes the source version and the projects: name, profile, the objects of one set and the
counts. In one transaction it makes a plate for each bed and remembers it in a new table, `fill_beds`. It answers with
the names of the projects and their beds, and the page writes the files under those names: only the farm knows which
names are taken. The route needs `catalog.manage` and `files.confirm`. Such a plate has no version until its bed is
sent. It says "Waiting for its file from OrcaSlicer" and does not print.

**Which plate a bed gets.** A bed for the source's own profile that holds the same parts as the source plate goes to
that plate: ×1 of a one-bracket plate makes nothing new. A bed with the same name, profile and contents as an earlier
one keeps that plate while it is active, so filling the same part twice makes no copies. An active plate made by hand
with the bed's name and the same parts is taken as well. When only the contents differ, such as ×5 of sets with two
clips instead of three, the project and its beds get the next number: "Cat wand 2 ×5 – Cat Tower 0.4".

**How a sent bed finds its plate.** OrcaSlicer names a job after the project's file and the bed, "Bracket Cat Tower
0.4_Bracket ×5 – Cat Tower 0.4", so an ordinary slicer plate link cannot be made ahead: its name would never match.
The plugin's lookup and the receiving of a file look among the waiting beds of the profile instead. A bed fits when
its name is the slicer plate's name, the job's name starts with the project's (compared without the characters
OrcaSlicer drops), and the objects and their counts are the same. A second download, "Bracket Cat Tower 0.4 (1).3mf",
still fits. An existing link is looked up first, and what a person picks in the plugin's window wins over both.
Separate copies and instances count alike. Beds named before the printer was part of the name still fit.

**A bed whose parts were renamed.** `fill_beds` keeps both names of an object: `name`, which the project has, and
`source`, which the source plate has. A sent file is compared by the first, two beds or a bed and its source by the
second, so a rename makes no second plate and a bed equal to the source still goes to the source's plate. The parts are
those the bed says. When the farm does not know one, the new name is offered for the part to create. A file that waits
for a person gets the right part proposed by the new name too, as long as no version says anything else about it.

Filling a bed again under other names forgets the names before, as with any other change to its project: a file sent
from the older download waits for a person.

**The first version.** The person who made the plates has already said what goes there, so a bed that fits becomes
version 1 by itself, whatever the automatic versions setting says. The parts of its objects are those confirmed on the
source version. The filaments must match filament profiles of the printer profile by name, as for a new plate today;
otherwise the file waits for a person with that plate proposed. Then the farm makes the usual slicer plate link under
the name the plugin sent, and later sends of the bed work as they do now.

Without the OrcaSlicer plugin the farm does not learn the bed's name. A plain send waits for a person, as it does
today.

**The project of a waiting plate.** A plate without a version was an empty page that nobody could act on (owner), so
the farm keeps the project until the first version comes. The page that made the plates sends the finished 3MF right
after the download, also when the server wrote it. It is stored once for all beds of the project: `fill_beds` has its
hash, the number of the plate's bed and how many beds there are. The plate's page names the parts, the counts and the
printer, gives the project under the name the farm knows a sent bed by, and says which bed to slice.

The project is let go when the plate gets a version, is deleted or is filled again. A file linked by hand gets the
project as its version's own if its objects and settings match and it has settings. A file from the plugin does not: the
plugin brings its own project.

Plates made before this have no project, and it cannot be put together again: their positions and settings were never
stored. The page says so and leads to filling the source plate again. A bed with the same parts and count from the
same source goes to such an empty plate even when its name differs, so those plates get their project that way.

## 7. API

| Route | Does | Needs |
|---|---|---|
| `POST /api/fills` | starts a server job: source version, parts and their names, counts, spacing, printers, and layouts found elsewhere | `files.upload` |
| `POST /api/fills/{id}/pause` | ends the search but not as enough, for another place to go on | its maker |
| `GET /api/fills?plateId=` | the person's latest job for a plate | `files.upload` |
| `GET /api/fills/{id}` | state, place in the queue, layouts so far | its maker |
| `POST /api/fills/{id}/stop`, `/more` | stops the search or runs it again, for one printer or all | its maker |
| `GET /api/fills/{id}/projects/{n}` | the assembled 3MF, `as` separate `copies` or `instances` | its maker |
| `GET /api/plate-versions/{id}/objects` | which part each object of the version's file is | `catalog.view` |
| `POST /api/plates/fill` | makes the plates and remembers their beds; `renamedTo` is an object's name in the project | `catalog.manage`, `files.confirm` |
| `PUT /api/plates/fill/project?beds=` | keeps the project of these beds, in the order of its plates | `catalog.manage`, `files.confirm` |
| `POST /api/plates/fill/project/sessions` | the same for a file over 8 MiB, in parts | `catalog.manage`, `files.confirm` |
| `GET /api/plates/{id}/filled-bed` | what a plate without a version waits for | `catalog.view` |
| `GET /api/plates/{id}/project` | the project of such a plate | signed in |

`POST /api/fills` answers 403 `fill_in_browser_only` when the setting says always in the browser. Jobs are a table,
`fill_jobs`. A person has one unfinished job at a time; a new one replaces it.

## 8. When something goes wrong

| Case | The page |
|---|---|
| The browser cannot run the module | the grid and bitmap results stay, and a line says the denser search did not run |
| The child process dies or runs out of memory | the job fails with the reason; layouts found before stay |
| The project is damaged or too large | the reason in place of the parts, nothing else is offered |
| The chosen version loses its project meanwhile | that printer says so and asks for another file |
| Making plates fails | nothing is made, the projects can still be downloaded |
| The farm does not keep a project | the plates and the download stay, the page says why and can send it again |

## 9. Approaches

**Where it computes.** Browser only: no load on the server, but the tab must stay open and a phone is slow. Server
only: works from a phone and survives a closed tab, but shares a small machine with the printers and needs a queue.
The session recommended the browser; the owner chose both, with a farm setting.

**What finds the layout.** Porting platenest's greedy packer to TypeScript alone needs no Rust, but misses copies: 18
brackets where Sparrow finds 23. Running platenest beside the server means Python and OpenCV in the image. Sparrow in
WebAssembly with a TypeScript packer for the beds it cannot take gives both; the owner chose this, WebAssembly first.

**How the project is made.** Writing meshes anew, as platenest does, loses painting and modifiers. Copying the
source's objects and adding instances keeps them, so this is the way.

## 10. What the trial showed

A 230 mm bed, 2 mm spacing. Node on a loaded laptop, one run each, up to 20 seconds.

| Shape | Grid | platenest, 60 s search | Sparrow module, quarter turns |
|---|---|---|---|
| Crescent | 12 | 21 | 21 |
| L bracket | 9 | 21 | 23 |
| Frame | 12 | 13 | 12 |
| Cat head | 20 | 20 | 20 |
| Wand handle | 8 | 18 | 19 |
| Rectangle | 40 | 42 | 42 |

Another run gave the bracket 22, so the largest count varies between runs. Sets worked too: 13 sets of a handle and
three small clips in 6 seconds. OrcaSlicer 2.5.4 sliced, from its command line, a project of three beds made of one
object with 16 instances, with another project's settings and the part's four walls.

The same module ran in a worker of Chrome 157 under the page's policy: 23 brackets in 18 seconds, 3 MB of memory, and
the page stayed responsive. Without `'wasm-unsafe-eval'` the browser refused to compile it.

The shapes of this trial were drawn straight, which hid how much the pose in the project matters. The same part fitted
11 times from one project and 12 times from another, on the same bed: a chevron that lay straight in one and turned
by 82 degrees in the other. How often a search of 30 seconds found the twelfth:

| Pose of the chevron | Found 12 |
|---|---|
| Straight | 6 of 31 |
| 82 degrees, its smallest rectangle | 27 of 31 |
| 10 to 70 degrees, in steps of 10 | 0 of 28 |
| Both poses in one search | 6 of 8, slower |
| Every 15 degrees in one search | 1 of 8 |

The bed with 12, turned back, is valid for the straight part too, so the pose changes what the search finds and not what
fits. Made-up shapes agree, in the most copies of two runs on a 230 mm bed:

| Shape | Drawn straight | Turned by 20 | Turned by 37 | Smallest rectangle |
|---|---|---|---|---|
| L bracket | 25 | 20 | 21 | 25 |
| Cat head | 22 | 19 | 19 | 21 |
| Wand handle | 20 | 17 | 16 | 20 |
| Rectangle | 40 | 34 | 33 | 40 |
| Crescent | 9 | 9 | 10 | 9 |

The crescent is why the pose of the project is tried as well.

A quarter turn of a part changed the count too, until platenest 0.5.0: of two places alike the bitmap packer took the
one whose turn came first in its list. Now each quarter turn gets to be the first. The most copies on a 100 mm bed
without Sparrow and without `compact`, for a part drawn at 0, 90, 180 and 270 degrees:

| Shape | platenest 0.4.0 | platenest 0.5.0 |
|---|---|---|
| L bracket | 7, 6, 6, 7 | 7, 7, 7, 7 |
| Hook | 14, 12, 16, 16 | 16, 16, 16, 16 |
| Wedge | 11, 12, 7, 10 | 12, 12, 12, 12 |
| Chevron | 9, 10, 10, 9 | 10, 10, 10, 10 |

Not tried yet: OrcaSlicer's window, beds sent by the plugin, several filaments, a project from a real printer preset,
a phone. The plan starts with a project saved from the window.

## 11. Tests

One set of cases, `cases/*.json` in platenest, is written so that the Python and the TypeScript library can both run
it. The shapes are those of platenest's `tests/shapes.py` (owner). A case gives outlines, counts, bed, excluded areas
and spacing, and what must hold:

- at least the stated number of copies, on no more beds than stated;
- on the exact outlines, gaps of at least the spacing less 0.01 mm, no overlap, all inside the allowed area;
- the same parts refused for the same reason.

Coordinates, angles, order and bitmaps are not compared: the rasterisers differ by about one percent of pixels along
an edge, and searches depend on time. A checker in Python, kept in the library, runs the cases against either
implementation; it is not part of `pnpm check`. Nothing is opened in the author's repository without the owner's word.

The project writer is tested on projects with modifiers, painted supports, several objects and several beds, and by
slicing them once in OrcaSlicer by hand. Search tests stop at a given count, not after a given time.

## 12. Order of work

Stacked pull requests in stages (owner), in the order of the plan: the shared cases, the module and the TypeScript
library first, then the page, the plates and the server jobs. The stage with the plates starts with one real send of a
named bed from OrcaSlicer's window through the plugin to a test farm, since the names in section 6 come from the
plugin's code. User documentation in both languages and its screenshots go with the page they describe.

## 13. Decided alone

- Besides "Without settings" the settings list holds only versions with a project. Rebuilding a project from the
  settings in a gcode is left out.
- Search limits: 30 seconds without a better result, two minutes in all, four for a part with two poses (4.2), one server job at a time, seven days kept.
- An existing plate is reused when the same bed with the same contents is made again.
- A bed made from two source plates of the same part is one plate: its name no longer tells them apart.
- Plates made with a wrong name before keep it.
- The farm keeps the finished project of a waiting plate instead of putting it together again: the same bytes, whatever
  happens to the source plate meanwhile. The cost is one file about the size of the source's project.
- A project with several beds is given whole, and the page says which bed is the plate's.
- A bed that fits a waiting plate becomes its first version without a question.
- Beds with a prime tower or a spiral vase are refused.
- Parts turn by quarter turns only. The owner later added a second pose to start from (4.2).
- "Without settings" is offered for every printer, but a file stays the default where there is one.
- Counts 1, 5, 10, 20 and "As many as fit" are ticked at first.
- `files.upload` is enough to compute on the server. Without it the page computes in the browser, whatever the
  setting.
- A person has one job for a plate, and asking again changes it: beds for the same printer, file, parts and spacing
  stay. A job for another plate ends the unfinished one and leaves its beds.
- The page sends a change to the server by itself, about a second after the last one. Opening the page with a job only
  shows it.
- Renaming a part never renames it in the catalog. Names given with **Only download the projects** are not remembered on
  the farm, so a person picks the part when linking such a file; the page says so.
- A name counts when the person leaves the field, so the names of the others do not jump while typing.
- From a part's page nothing is asked first: the page takes a plate by itself and shows which, with the others to
  choose from (2.4).
- A search needs no memory limit of its own beside the child's: 1 GiB, enough for a part of more than a million
  triangles. A child that says nothing for five minutes is ended.

## 14. Left to the builder

The names of modules inside the package, how the child process reports progress, the zip library, the exact list of
settings that travel with the part (within the groups of section 5), and the phone layout by the style guide.
