# The OrcaSlicer plugin

Status: designed with the owner on 2026-11-15. Not built. Covers backlog items {12.4bu} (an OrcaSlicer
plugin that sends the project) and F172 (slicer uploads in parts and compressed). Builds on
`2026-11-14-personal-slicer-addresses-design.md`, `2026-11-14-upload-sessions-design.md`,
`2026-11-14-slicer-moonraker-api-design.md`, `2026-11-14-plate-version-project-design.md` and M2b spec 2.3
and 2.4. Values nobody ruled on are marked **[default]**.

## Why

A slicer sends a file to a slicer address in one multipart request. Three things follow from that:

- A file over 100 MB fails at the Cloudflare tunnel before it reaches the farm (upload sessions design,
  section 6). The web app sends large files in parts; a slicer cannot.
- The file travels as plain text. Gcode compresses to a fifth or less, and the farm stores it compressed
  anyway (gcode compression design).
- The farm learns nothing about where the file came from in the slicer: not the project, not the plate of
  the project. So every re-slice waits under **Files that need attention** until someone links it to its
  plate, and the project 3MF has to be dragged onto the version by hand.

OrcaSlicer 2.5.0 runs plugins written in Python. A plugin of type `printer-connection` (a "printer agent")
takes over the slicer's **Print** and **Send** buttons for the printer profiles that select it, and gets the
sliced file. It can send that file any way it likes, show its own dialogs, and save a copy of the open
project with its models (`orca.host.plater().export_3mf_copy`). The farm ships such a plugin.

## Releases

The plugin comes in three releases, each one built and merged when the owner asks for it:

| Release | What it adds |
|---|---|
| 1. Sending | The printer agent. **Send** compresses the plate's gcode and sends it in parts. The farm serves the plugin and tells it when a newer one is out. Closes F172. |
| 2. Plate links | A plate of a slicer project is linked to a plate of the farm. **Send** asks where the file goes; a linked plate's re-slice becomes the next version without a visit to the farm. |
| 3. The project | **Send** also sends the project 3MF, which the farm attaches to the version or the waiting upload. Closes {12.4bu}. |

Release 1 comes first because nobody has run a Python printer agent against a farm yet. The plumbing of
the agent (threads, callbacks, which file it gets) is checked on the smallest change before dialogs are
built on it.

## What the person does

The running example: printers Luna, Mittens and Tiger share the profile "Cat Tower 0.4". Whiskers has a
slicer address for it (personal slicer addresses design) and slices in OrcaSlicer 2.5 from the project
"Cat wand", whose plate 1 holds four wand handles. The farm has the plate "Wand handles x4" for "Cat Tower
0.4", newest version 3.

### Setting up (release 1)

1. In the farm, **Printer models** → "Cat Tower 0.4" → **Show the address**. Next to the address and the
   steps for a plain slicer, the dialog offers **Download the plugin for OrcaSlicer 2.5** and three steps.
2. In OrcaSlicer, **Plugins** → **Install local plugin**, pick the downloaded file and restart OrcaSlicer
   (2.5.1 lists a new agent only after a restart).
3. **Preferences** → **Developer** → turn on **Use printer agents instead of print hosts**.
4. In the printer profile "Cat Tower 0.4", set **Printer agent** to "plastic-barrel".
5. In the same profile, **Capabilities** → **Configure…** opens the plugin's own settings form (fields
   **Slicer address**, **Key**, **Send the project with each plate**). Whiskers pastes **Settings for the
   plugin** from the farm's address dialog, a JSON snippet `{"address": …, "apiKey": …}` that fills both
   fields, saves the form and the profile. The snippet carries the key only while the dialog shows it.
6. The first time, OrcaSlicer lists the device with a lock and asks for an access code when Whiskers picks
   it in the send window; an empty code is fine (OrcaSlicer stores `88888888`), the plugin ignores it.

With the switch in step 3 on, OrcaSlicer 2.5.1 hides the physical printer's host and key, so they cannot
be the place for the address. A profile that has them from before keeps working: the plugin falls back on
them when its own settings are empty.

The switch in step 3 is OrcaSlicer's, and it applies to every printer that is not a Bambu Lab one. A printer
profile that sends straight to its own Moonraker, such as Whiskers's printer at home, must pick OrcaSlicer's
built-in agent "Moonraker" in its **Printer agent** field, or its Send stops working: OrcaSlicer's default
agent for other printers does nothing. The dialog and the guide say so in one line.

### Sending (release 1)

1. Whiskers slices plate 1 and presses **Send** (or **Print**; both do the same, see Decisions).
2. OrcaSlicer's own send progress shows "Compressing", then "Sending to the farm 34 %", then "Reading the
   file on the farm".
3. The file arrives as it does today through the slicer address: an upload sent by Whiskers through the
   "Cat Tower 0.4" address. A notification in OrcaSlicer's 3D view says what became of it: "Waiting on the
   farm: Wand handles x4" with a link **Open the farm**, or "Wand handles x4: version 4" when the farm's
   `plateAutoVersion` made a version, or "This is version 3 already".
4. When something fails, OrcaSlicer's send dialog shows the farm's message, for example "The file is
   larger than this farm takes (400 MiB)".

### Sending a linked plate (release 2)

1. The first time Whiskers sends plate 1 of "Cat wand", OrcaSlicer shows the plugin's window **Where does
   plate 1 of “Cat wand” go?**:
   - "Wand handles x4", proposed the way the farm proposes a plate today (M2b spec 2.3: by the parts the
     objects print and their counts);
   - **Another plate…**, a list of the plates of "Cat Tower 0.4";
   - **New plate** with a name field;
   - **Decide on the farm**: the file waits as today.

   The window also has the box **New version right away**, ticked, and the box **Remember for this slicer
   plate**, ticked. Enter sends.
2. The farm keeps the link "plate 1 of Cat wand, for Cat Tower 0.4 → Wand handles x4".
3. Every later Send of that plate shows the same window with "Wand handles x4" chosen, both boxes ticked
   and **Remember** hidden until the choice changes. Enter sends.
4. When the shape of the plate is unchanged (see "When a send becomes a version"), version 4 appears at
   once with the object and slot maps of version 3, and the notification says "Wand handles x4: version 4,
   maps copied". When it changed, the file waits under **Files that need attention** with "Wand handles x4"
   picked and the reason ("objects changed").
5. To try hollow handles without touching the plate, Whiskers picks **New plate** → "Wand handles x4
   hollow" and unticks **Remember**. The farm makes the new plate (see "A new plate from the slicer"), and
   the next Send of plate 1 goes to "Wand handles x4" again.

Only people who may confirm files (`files.confirm`) see the window. Ginger, who has only `files.upload`,
sends a linked plate as today: the file waits, with the linked plate proposed.

The link shows on the farm in two places: in the **Link the file** dialog of a waiting upload that came
from a slicer plate ("From plate 1 of Cat wand", a **Remember for this slicer plate** box, and **Remove the
link** when one exists), and on the plate page, as a line under the plate's name: "Linked slicer plates:
plate 1 of Cat wand" with a remove button for people with `files.confirm`.

### Sending the project (release 3)

Whiskers changes nothing. Each Send also saves a copy of the open project, unsaved changes included, and
sends it after the gcode. It ends up on the version the gcode became, or on the waiting upload, which hands
it to the version when someone confirms it (project design, "What changes for people", step 4). A plugin
setting **Send the project with each plate**, on by default **[default]**, turns it off. It is the
capability's config key `send_project_with_each_plate`, a box in the plugin's settings form.

## Without the plugin

Nothing changes for a slicer without the plugin. The slicer address keeps answering the OctoPrint and
Moonraker routes, in one request, plain gcode, files up to Cloudflare's limit through the tunnel. PrusaSlicer,
Bambu Studio and OrcaSlicer before 2.5 keep working as they do.

## Release 1: sending

### The agent

The plugin registers one capability, a printer agent with the ID `plastic-barrel` and the display name
"Plastic Barrel". The capability itself is named `plastic-barrel`, like the ID, and is never renamed (see
"The capability's name").

- **Settings.** The capability's config holds `address`, `apiKey` and `send_project_with_each_plate`
  (`get_default_config` returns all three, the first two empty). OrcaSlicer keeps a capability's config per
  printer profile (the profile's override of the global config) and `get_config()` answers the one of the
  profile being edited, so each profile has its own slicer address. The agent offers its own HTML form for
  it (`has_config_ui`/`get_config_ui`, saved through `window.orca.saveConfig`); pasting the farm's JSON
  snippet into either field fills both.
- **Where the address comes from.** The agent's `address` and `apiKey` first; else the profile's
  `print_host`, `printhost_port` and `printhost_apikey`, read through `orca.host.preset_bundle()`; the key
  last from the access code OrcaSlicer passes, unless it is OrcaSlicer's placeholder `88888888`.
  When that host has no `/slicer/<code>`, the message says that the plugin has no farm address of its own in
  this profile and where to paste one. OrcaSlicer's own host in `PrinterConnectionParams` is useless: it
  reduces the address to `host:port` (`MachineObject::connect` in OrcaSlicer 2.5.1).
- **Discovery.** On switching to the agent OrcaSlicer calls `start_discovery` and expects the agent to
  announce its devices through the SSDP callback; with no physical printer host nothing else creates one.
  The agent announces one device per slicer address, its id made of the farm's host and the address's
  code, first named "plastic-barrel (host)" and then, after `farm/info` on its own thread, "Cat Tower 0.4
  on the farm" or what went wrong ("plastic-barrel: the farm refused the key"). Without a usable address
  it announces the device `plastic-barrel-setup`, named after the reason ("plastic-barrel: farm address not
  set"), whose connection fails with the full reason, so the send window says what to do instead of "No
  available printers". The lifecycle events `PresetSelected` and `PresetSaved` announce again when the
  address changed. The device's id is the farm's host as OrcaSlicer names a printer host (`host[:port]`),
  so a device OrcaSlicer already knows there (a physical printer with that host) is taken over with its
  access code and listed at once. The device names no model (`dev_type` empty): OrcaSlicer compares a
  device's model with the vendor profile's model id, which a plugin cannot read, and blocks Send on a
  mismatch, while an unknown model only earns a warning. The plugin's words follow OrcaSlicer's language
  (`app_info`), not the farm's.
- **What the send window asks.** Before it lets a file go, OrcaSlicer asks the device for `get_version`
  and `pushall`; the agent answers both (a version module named "ota" and its idle state), as OrcaSlicer's
  Moonraker agent does.
- **Permissions.** OrcaSlicer 2.5.1 keeps a network grant for the exact URL of a `urllib` request but for
  the host of an `http.client` connection, so the agent uses `http.client`: one answer covers every route.
  The `.gcode.3mf` it is handed lies in OrcaSlicer's temporary folder (`<tmp>/orcaslicer_<uid>/
  orcaslicer_model/…`, a new name per run); the agent asks for that folder (`fs_read`, `/*`) when it loads,
  the only moment OrcaSlicer takes a folder-wide request. Files the agent writes stay in its own folder
  under OrcaSlicer's data folder, which needs no grant.
- **Print and Send.** After **Print** OrcaSlicer switches to the Device tab; after **Send** it does not.
  The guide recommends **Send**.
- **Access code.** OrcaSlicer lists a LAN device in the send window only with an access code, stored per
  device and agent, and a Python agent cannot set one. A newly announced device therefore shows with a lock
  the first time; OrcaSlicer's dialog takes up to 12 letters and digits and stores `88888888` for an empty
  one. The agent ignores that code; the key comes from its settings.
- **Connection.** `connect_printer` resolves the address as above, calls `GET <address>/farm/info` on its
  own thread and reports the connection as up or failed. On success it names the device after the profile
  ("Cat Tower 0.4 on the farm").
- **The device's state.** OrcaSlicer's send dialog refuses to send to a device without storage, and drops a
  device that has said nothing for 30 seconds. The agent pushes a minimal idle state with storage
  (`push_status` with `sdcard` and `home_flag`, as OrcaSlicer's Moonraker agent does) on connecting and
  every 5 seconds. The Device tab shows no temperatures or progress.
- **Threads.** OrcaSlicer audits a plugin's file and network access and asks the person; on a job thread
  the question is asked in the background and the first attempt is refused. The agent therefore asks for
  thread permission when it loads (`orca.request_permissions(threading=True)`), starts its threads on the UI
  thread when it connects, and does the sending on its own thread while OrcaSlicer's job thread relays the
  progress and the cancel, as the published orca-bambuddy plugin does. Without a thread it sends on the job
  thread.
- **The connection check.** OrcaSlicer calls the send method with `project_name = "verify_job"` to test a
  connection. The agent answers from `farm/info` and sends nothing.
- **Send and Print.** `start_send_gcode_to_sdcard` and `start_local_print` get the plate's `.gcode.3mf`
  (`PrintParams.filename`). The agent takes `Metadata/plate_<n>.gcode` out of it, where `n` is the plate
  being sent, and sends that gcode. The `.gcode.3mf` itself is not sent: the farm refuses it (M2b spec 2.1),
  and what it adds is read from the project in release 3. **Print** sends with `print=true`, which the farm
  records as "Upload and print" and starts nothing (M2b decision 14). `PrintParams.plate_index` counts
  from 1; a `.gcode.3mf` with a single plate under another number sends that plate, as OrcaSlicer's
  Moonraker agent does.
- **Progress and failures.** OrcaSlicer shows the send stage `Upload` with a percent and a text in brackets
  after its own words, so the agent reports every step at that stage. A failure is reported as the stage
  `Error` with the farm's message, which OrcaSlicer shows in its error details, and the send returns
  `-5010` (upload failed); a cancel returns `-18`.
- **The file name** is the one OrcaSlicer gives the job (`project_name` without `.3mf`), ending in
  `.gcode`, as a plain Send would name it.

### The capability's name

OrcaSlicer files a capability's settings under the plugin's key, the capability's name and its type, and
finds them only by an exact match of all three (`CapabilityConfigDocument::find` in `PluginConfig.cpp`). The
name is what `get_name()` returned when the plugin loaded. Two more things depend on it, since a printer
profile's `printer_agent` holds the agent's ID and OrcaSlicer compares that with capability names:

- the profile's **Configure…** dialog lists a capability only when its name is that ID
  (`PluginResolver.cpp`);
- when a person changes the profile's **Printer agent**, settings whose name is not the new ID are deleted
  (`prune_stale_plugin_overrides`, called from `Tab.cpp`).

So the name is the ID, `plastic-barrel`, and a test holds it there. OrcaSlicer shows it in its **Plugins**
window; the **Printer agent** list shows the display name.

Plugins 1.4.1 and 1.4.2 named the capability "Plastic Barrel". They lost the settings of every profile, and
the profile's dialog did not list them, so an address could only be saved in the **Plugins** window, for
every profile at once. When the settings under `plastic-barrel` have no address, the agent looks for an
entry named "Plastic Barrel" with an address under its own plugin key:

1. in the profile's `printer_plugin_config_overrides`, through the preset API, which answers the text escaped;
2. in OrcaSlicer's `orca_plugins/config.json`, which holds the settings for every profile. Plugins may read
   OrcaSlicer's data folder without a grant, and the file's name is not on the list of refused ones.

The form starts from the same settings, and saving it stores them under `plastic-barrel`. An empty address
is no choice of a person's: when OrcaSlicer loads a plugin and finds no settings under the capability's name,
it stores `get_default_config` for every profile itself (`PluginManager.cpp`). So a person who empties the
address while an old entry still has one gets the old one back.

Read in the source of OrcaSlicer 2.5.5; the matching and the folder's access are the same in 2.5.1.

### Compressing and sending

1. The agent gzips the gcode into a temporary file (Python's `gzip`, level 6 **[default]**) and so knows the
   size it will send. The file sits in the plugin's own folder under OrcaSlicer's data folder, where
   OrcaSlicer lets a plugin write without asking.
2. It opens a session at `POST <address>/farm/sessions` with the name, the compressed size, the plain size,
   `encoding: "gzip"` and `print`.
3. It sends the parts in order with `PATCH`, in parts of the size the farm suggests (8 MiB), reporting the
   share sent through OrcaSlicer's progress callback, and checking OrcaSlicer's cancel callback between
   parts.
4. When a part fails for the network or a 5xx, it waits and resumes from the offset the farm reports, as the
   web app does (upload sessions design, section 5: 1, 2, 4, 8, then every 15 seconds, up to 10 tries in a
   row).
5. It finishes the session and asks for its state every second until `done` or `failed`, showing "Reading
   the file on the farm".
6. It deletes the temporary file, whatever happened.

A cancelled send stops sending; the farm drops the session after an hour unused (upload sessions design,
section 3).

### The routes under the address

The plugin speaks the farm's own protocol under the slicer address, next to the OctoPrint and Moonraker
routes. Every route checks the key in `X-Api-Key` as the others do (403 `invalid_slicer_key` before a body
is read), and acts as the address's owner.

| Route | What it does |
|---|---|
| `GET /slicer/<segment>/farm/info` | `{ pluginVersion, language, profile: { id, name }, canConfirm, partSizeBytes, maxPlainBytes }`: the version of the plugin this farm serves, the owner's effective language, the address's profile, whether the owner holds `files.confirm`, the suggested part size and the farm's `gcodeMaxMiB` in bytes. Reads nothing else and does not touch `last_file_at`. |
| `POST /slicer/<segment>/farm/sessions` | Opens an upload session (upload sessions design, section 2) for a gcode upload through this address. Body: `name`, `sizeBytes` (the bytes that will be sent), `plainSizeBytes`, `encoding` (`identity` or `gzip`), `print`. `plainSizeBytes` is checked against `gcodeMaxMiB` (413 `file_too_large`) and against the room on the disk (507 `storage_full`). |
| `PATCH /slicer/<segment>/farm/sessions/<id>?offset=<n>` | A part, as `PATCH /api/upload-sessions/<id>`. |
| `POST /slicer/<segment>/farm/sessions/<id>/finish` | The finish, as the session API's. |
| `GET /slicer/<segment>/farm/sessions/<id>` | The state, as the session API's. When `done`, `result` is `{ kind, uploadId?, plateName?, versionNumber? }`: `waiting`, `version_added` or `already`. |

A session opened through an address belongs to that address: another address, or the same id under the
session API with a cookie, gets 404.

The finish hands the bytes to the same handling as an upload through `POST /slicer/<segment>/api/files/local`:
source `slicer`, sent by the owner, the address's profile, `last_file_at` set. A `gzip` session is
decompressed as a stream on the way in; output past `plainSizeBytes` ends it with 413 `past_declared_size`,
so a small compressed file cannot fill the disk. The check of the file's first bytes (a 3MF, binary gcode,
not gcode) runs on the decompressed bytes at the finish for a `gzip` session, and on the first 4 KiB as
today for an `identity` one.

### Versions and updates

- The plugin is one Python file with a PEP 723 header, `plastic_barrel_orca.py`, whose header carries its
  version. OrcaSlicer installs it from **Install local plugin**.
- The server image carries the file. `GET /api/slicer-plugins/orcaslicer` downloads it for a person with
  `files.upload`; the address dialog links there. `farm/info` gives its version.
- When the plugin connects and the farm serves a newer version than its own, it shows once per OrcaSlicer
  run a notification: "The farm has a newer plastic-barrel plugin (1.2.0). Download it from the slicer
  address dialog." with **Open the farm**.
- When `farm/info` answers 404 (a farm older than the plugin), the plugin sends the plain gcode in one
  request to the address's OctoPrint route, as a slicer without the plugin does, and says once per run
  "This farm is older than the plugin: files go uncompressed and in one request."
- The same file is attached to the project's GitHub release of the same server version, for people who
  want it without a farm at hand.

### Messages

The plugin's own strings (progress stages, notifications, the release 2 window) come in English and
Ukrainian inside the plugin, picked by `language` from `farm/info` **[default]**. The farm's error messages
come from the farm as they are.

## Release 2: plate links

### What identifies a slicer plate

A link joins a key of a slicer plate to a farm plate: the address's printer profile, the project name and
the plate key. The project name is the name OrcaSlicer gives the job, which is the project's file name. A job
without a name has no key (see "A send without a name"). The
plate key is the plate's name when the person named it in OrcaSlicer, otherwise its number (`#1`) **[default]**.
The plugin reads both from the `.gcode.3mf` it is given (`plater_name` of the plate in
`Metadata/model_settings.config`, and the plate's `object` entries in `Metadata/slice_info.config`, without
skipped ones) and sends them with the object names of the plate. The farm compares object names by their
base names, since the project calls an object `handle.stl` where the gcode says `handle_1`.

The plugin cannot write into the project (OrcaSlicer's plugin API is read-only), so the link lives on the
farm. Two people who slice the same project file share its links. A renamed project or plate has no link;
the window then asks again, with the farm's proposal on top.

### A send without a name

OrcaSlicer 2.5 can lose the project's name. The send and print dialogs pass it through a `boost::filesystem`
path (`SendToPrinter.cpp` and `SelectMachine.cpp`, `set_default`), which wxWidgets fills in the encoding of
the process's locale. The Linux AppImage starts with `LC_ALL=C` (its `AppRun`), and the Python that 2.5
embeds sets `LC_CTYPE` from it, so a name with a letter outside ASCII becomes empty. An unsaved project is
not affected as such: it goes by the name of its first object.

What the plugin gets for the project "Котяча вудка":

- **Send** (`SendJob.cpp` adds `.gcode.3mf`): `project_name` is `.gcode.3mf`, and the file is named
  `print.gcode`;
- **Print** (`PrintJob.cpp`): `project_name` is empty, and the file is named after the temporary file
  `.<process id>.<counter>.3mf`, for example `12345.4.gcode`.

Neither name identifies a project. The plugin then asks OrcaSlicer where the project is saved
(`orca.host.plater().project_path()`, on the UI thread), which keeps the name whole, and names the job as
OrcaSlicer would: the file's name, then `_<plate name>` for a named plate or `_plate_<n>` when the project
has several, less the characters `<>[]:/\|?*"` that its send dialogs drop. The same project sent from a computer that does not lose the name so finds the same link.

A project never saved has no path and stays without a name. For such a send the plugin ignores the link and the remembered **Print
once** in the lookup's answer, hides **Remember for this slicer plate**, and opens the session without
`slicerPlate` and `remember`. The proposal by objects, `target` and `autoVersion` work as for any send. A
waiting file then names no slicer plate in **Link the file**, so no link can be made there either.

### The window

The plugin calls `POST <address>/farm/plate-links/lookup` with the project name, the plate key, the file
name and the object names. The answer: the linked plate or none, the proposed plate or none (M2b spec 2.3
plus the object names), and the plates of the profile by name. With `canConfirm` false the plugin shows no
window and sends the slicer plate's key along, so the farm can propose the linked plate.

The window is a modal HTML dialog of OrcaSlicer, styled with OrcaSlicer's theme variables (`--orca-bg`,
`--orca-fg`, `--orca-muted`, `--orca-border`, `--orca-accent`, `--orca-font`). OrcaSlicer 2.5.1 has no
`orca.host.ui.show_dialog`; the plugin calls `orca.host.ui.create_window(html, style=WINDOW_MODAL,
on_submit=…, on_close=…)`, which returns at once, and waits for the page's `window.orca.submit(answer)`
or `window.orca.close()` (`PluginHostUi.cpp`, `WebDialog.cpp`, `WebHosting.cpp` in OrcaSlicer 2.5.1). A
cancel in OrcaSlicer's send dialog while the window is open closes it. The choices go into the session's
opening body: `slicerPlate` (project name and plate key, sent with every session that has a name), `target`
(a plate id, a new plate's name, or none), `autoVersion` and `remember`. Escape cancels the send before
anything is sent. A farm without the lookup route (404) gets no window, and a farm without plate links
ignores the extra fields.

### When a send becomes a version

At the finish, when the owner holds `files.confirm`:

- **A target plate and `autoVersion`.** When the file fits the plate's newest version the way M2b spec 2.4
  "Automatic versions" defines it (the same object names, the same number of slots, the same filament
  profile and feed per slot), it becomes the next version with the maps and tags copied, as
  `plateAutoVersion` does. Otherwise it waits with the plate picked and the reason. The farm setting
  `plateAutoVersion` is not consulted for such a send: the person decided in the window.
- **A target plate without `autoVersion`.** The file waits with the plate picked.
- **No target.** The file waits as today, and `plateAutoVersion` applies as it does to any slicer upload.

Without `files.confirm`, `target`, `autoVersion` and `remember` are ignored; the linked plate is only
proposed.

### A new plate from the slicer

With a new plate's name and `autoVersion`, the farm makes the plate and its version 1 at once when every
object finds exactly one part by the rules of **Link the file** (M2b spec 2.4: name matching, copies, an
object named by a number takes the part above it), the slots fill themselves (M2a 2.5), and the file was
sliced for the address's profile. The plate gets the products the dialog would find by its parts, or none;
it never makes a product. It gets no tags. Otherwise, or without `autoVersion`, the file waits with the
reason "new plate: Wand handles x4 hollow" and the name filled in.

### Remember

`remember` makes or moves the link of the slicer plate to the target plate at the finish. For a new plate
the link is made when the plate is, at once or when someone confirms the waiting upload. Confirming a
waiting upload that carries a slicer plate's key in **Link the file** makes or moves the link when its
**Remember for this slicer plate** box is ticked (ticked by default when the send asked for it or a link
exists).

### Data and API

- A new table `slicer_plate_links`: `id`, `printer_profile_id` (references `printer_profiles`, on delete
  cascade), `project_name`, `plate_key`, `plate_id` (references `plates`, on delete cascade), `made_by`
  (references `users`, on delete set null), `made_at`, `updated_at`; unique `(printer_profile_id,
  project_name, plate_key)`.
- `plate_uploads.slicer_plate` (jsonb, nullable): `{ projectName, plateKey, remember, newPlateName }` from
  the send, read by **Link the file**.
- `describeTable` for the new table and column; `pnpm docs:schema`.
- `POST /slicer/<segment>/farm/plate-links/lookup` as above.
- `GET /api/plates/{id}/slicer-links` (`catalog.view`, as the plate page) and `DELETE /api/slicer-plate-links/{id}`
  (`files.confirm`) for the plate page; the upload in the API gains `slicerPlate`, and confirming it takes
  `rememberSlicerPlate`.

## Release 3: the project

- Before it sends the gcode, the agent asks OrcaSlicer's UI thread to run
  `orca.host.plater().export_3mf_copy(<temporary file>)` (through the `queue_on_main` callback the host
  gives every agent) and waits for it, up to 60 seconds **[default]**. The export renders thumbnails, which
  only the UI thread may do; the agent's send runs on a job thread.
- When the gcode's session is `done`, the agent sends the project in parts to the version it became
  (`/slicer/<segment>/farm/plate-versions/<id>/project/sessions`) or to the waiting upload
  (`/slicer/<segment>/farm/uploads/<id>/project/sessions`). These routes do what the project design's
  session routes do, through the address. The project is not compressed again: a 3MF is a zip. The gcode
  session's result names the `versionId` of `version_added` and `already` for this.
- The version route takes a version of the address's profile that has no project (409 `project_exists`
  otherwise), whether or not it came through the address, since an `already` version may have come from
  the browser; replacing a project stays a person's job on the farm. The upload route takes a waiting
  upload that came through the address; replacing its project needs `files.confirm`, as the cookie route.
- The plugin attaches with `accept=mismatch`: the project and the gcode are copies of the same moment in
  the slicer, and the farm keeps the differences it finds and shows them (project design, "Checking that it
  belongs").
- When the gcode was `already` a version, the project goes to that version only if it has none: the farm
  answers 409 `project_exists`, and the plugin says nothing.
- A project that fails to export or to send does not undo the gcode. The notification says "Sent the
  file; the project was not sent: <reason>".

## The package

- `packages/orca-plugin/`: the plugin file, its tests and a `package.json` whose `test` script runs them with
  Python's own `unittest` (no dependencies) against a fake `orca` module and a small HTTP server in the
  test. `pnpm check` runs them. Developing it needs Python 3.12, the version OrcaSlicer embeds.
- The plugin uses only Python's standard library: `gzip`, `zipfile`, `urllib.request`, `json`, `threading`.
  OrcaSlicer audits file and network access and asks the person once.
- Licence: AGPL-3.0, like the rest of the repository, under the same contributor licence agreement, so the
  owner can offer it under other terms too (ADR 0008, ADR 0016). OrcaSlicer is AGPL-3.0 as well.

## Decisions

The owner's, on 2026-11-15:

1. **Three releases.** Sending first (compression and parts), then plate links, then the project.
2. **A printer agent**, with the three setup steps in OrcaSlicer; the address and key of the personal slicer
   address are the sign-in.
3. **The farm serves the plugin** from the slicer address dialog and tells the plugin when it has a newer
   one; the GitHub release carries the same file.
4. **AGPL-3.0** under the contributor licence agreement.
5. **Links are made in the plugin's window** at Send and shown, changed and removed on the farm.
6. **A linked send becomes a version only when the shape is unchanged**; otherwise it waits with its plate
   picked.
7. **The window shows at every Send**, with **New version right away** ticked; a different target is for
   this send only unless **Remember** is ticked.
8. **A new plate from the slicer** is made at once when every object finds its part, and waits with its
   name filled in otherwise.

Decided in this design without the owner:

- **gzip, not zstd.** Python 3.12 has no zstd in its standard library (it arrives in 3.14), and a zstd
  package brings native code for every platform OrcaSlicer runs on. gzip shrinks gcode to about a quarter,
  zstd level 3 to about a fifth (gcode compression design); the difference is a few megabytes on a large
  file. The farm stores the file with its own zstd as before.
- **Always a session**, even for a small file, which then goes in one part. One way to send, one set of
  tests.
- **Print and Send do the same.** The farm never starts a print from a slicer; Print only marks the upload
  "Upload and print".
- **Plain gcode, not the `.gcode.3mf`.** The farm refuses `.gcode.3mf`, and the project of release 3
  carries more than it.
- **A plugin without dependencies, in one file**, so that it installs from the disk with no network and the
  farm serves a single file.
- **The farm's language** for the plugin's strings, because the plugin cannot read OrcaSlicer's.
- **The window only for `files.confirm`.** Linking and auto versions confirm files; a person without that
  right sends as today.
- **A link per printer profile.** Farm plates belong to a profile, so the same slicer plate sliced for
  another profile is another link.
- **Release 2, decided while building it.** `remember` with a target plate makes the link even when the
  file turns out to be a version already. A new plate from the slicer is not made at once when an active
  plate of the profile has its name, nor when a slot's filament profile name fits none or several of the
  profile's; the file waits with the name filled in. The proposal by object names takes the one active
  plate whose newest version has the same object base names, none when several do. A version after the
  first says "maps copied" in the plugin's notification, whatever made it. The plugin is version 1.1.0.
- **Matching by parts, 2026-12-21.** The proposal follows M2b spec 2.3 as revised that day. A link is
  set aside for a send whose objects the farm knows as parts the linked plate has none of, since many
  projects arrive under one name such as `print`; the link itself stays. A new plate is not made at once
  when an object was confirmed as another part than the one it is named like.
- **No link without a name, 2026-12-22.** A job without a name takes the one of the project's file. Without
  that either, the send finds and makes no link (see "A send without a name"), and the farm takes `target`, `autoVersion` and `servicePlate` without `slicerPlate`. A
  service plate's box is not filled in when such a file waits, since that wish is kept with the slicer
  plate. The plugin is version 1.4.2.

- **The capability's name, 2026-12-29.** It is `plastic-barrel` again, and settings saved under the name of
  1.4.1 and 1.4.2 are read too (see "The capability's name"). The plugin is version 1.4.3.

## Out of scope

- The Device tab: printer state, cameras, filaments, controls.
- Starting a print from the slicer, picking a printer, filament mapping.
- Slicing on the server ({12.4bv}).
- The OrcaSlicer Cloud plugin hub. Later, when OrcaSlicer's plugin API settles.
- PrusaSlicer, Bambu Studio and OrcaSlicer before 2.5: they keep the plain slicer address.
- Showing a plate's links anywhere but the plate page and **Link the file**.

## Not verified

Read in OrcaSlicer's source and plugin documentation (main at `3bfabc98`, wiki at `3ddc378d`), not run:

- that a Python agent's send gets the `.gcode.3mf` of the plate and which plate number it names. Read in
  the source of 2.5.1 (`SendJob.cpp`, `PrintJob.cpp`): `filename` is the plate's `.gcode.3mf` in OrcaSlicer's
  temporary folder, `plate_index` the plate counted from 1;
- how `PrinterConnectionParams.host` carries an address with a path. Read in the source of 2.5.1: it does
  not; OrcaSlicer strips the path, and the agent reads the printer profile instead (see "The agent");
- what OrcaSlicer's progress callback expects for stages and percent in a Python agent. Read in the source
  of 2.5.1: see "Progress and failures" under "The agent";
- which dialog **Print** opens for a non-Bambu printer with agents on. Read in the source of 2.5.1:
  OrcaSlicer's print dialog (`SelectMachineDialog`), which then calls `start_local_print`; **Send** opens
  `SendToPrinterDialog`, which calls `start_send_gcode_to_sdcard`. Whether either dialog lets a send
  through to a device with only the pushed idle state is the main thing to see by hand;
- that `export_3mf_copy` works when queued from an agent's job thread (release 3);
- the release 2 window in OrcaSlicer itself: its look in the light and dark themes, Enter and Escape, and
  that a modal window opened from the plugin's thread shows over the send dialog. Checked only in a
  browser with OrcaSlicer's theme variables and a stand-in for `window.orca`;
- what the Device tab shows for an agent that reports no temperatures.

Release 1's last task checks each of these by hand against OrcaSlicer 2.5.1 and writes down what it found.
OrcaSlicer calls its plugin API not final (OrcaSlicer discussion #14878), so a later OrcaSlicer may break the
plugin; the plugin names the OrcaSlicer version it was checked with in its header.

## Testing

- Server: `farm/info` with a right and a wrong key; a gzip session stored like a plain upload; a session
  whose output passes `plainSizeBytes` stopped; a 3MF inside a gzip session refused at the finish; a session
  of one address unseen by another; `last_file_at` set only by a finish.
- Release 2: the lookup's linked and proposed plate; each finish rule above, with and without
  `files.confirm`; a new plate made when every object resolves, and waiting otherwise; `remember` making and
  moving a link; a link made when a waiting upload is confirmed; links gone with their plate or profile.
- Release 3: a project on the version a send became, on a waiting upload, on an `already` version with and
  without a project.
- Plugin: taking the plate gcode from a `.gcode.3mf` built in the test; gzip and parts against a test server;
  resuming after a dropped part; cancelling; the fallback to one request on 404; the newer-version notice;
  every string has a Ukrainian text.
- By hand: OrcaSlicer 2.5.1 with the plugin against `pnpm dev:server`, a file over 100 MB, and the points of
  "Not verified".

Fixtures are cat toys (a wand handle and feather clips), never files from a farm.

## Left to the builder

The window's layout within OrcaSlicer's theme; the exact strings and their Ukrainian; the gzip temporary
file's place (`plugin.storage()` or the system's temporary folder); the shape of the address dialog's
plugin block within the style guide.
