"""Plain printing: **Print once** in the window, on a printer or picked on the farm, and what the
notification says after the send."""

import datetime
import json
import os
import shutil
import subprocess
import tempfile
import unittest

from support import HANDLE_GCODE, KEY, FakeFarm, gcode_3mf, orca, plugin
from test_agent import Recorder
from test_plate_links import HANDLES, PLATES, WANDS, window_data

pa = orca.printer_agent
UTC = datetime.timezone.utc

LUNA = "4b0d9f0e-cafe-4a7e-9b1e-0000000000b1"
MITTENS = "4b0d9f0e-cafe-4a7e-9b1e-0000000000b2"
TIGER = "4b0d9f0e-cafe-4a7e-9b1e-0000000000b3"
WHISKERS = "4b0d9f0e-cafe-4a7e-9b1e-0000000000b4"
UPLOAD = "4b0d9f0e-cafe-4a7e-9b1e-0000000000c1"
RUN = "4b0d9f0e-cafe-4a7e-9b1e-0000000000d1"

ORANGE = {"material": "PLA", "colour": "orange", "name": None, "remainingG": 640}


def printer(id_, name, refusals=(), **rest):
    return {
        "id": id_,
        "name": name,
        "canStart": len(refusals) == 0,
        "refusals": list(refusals),
        "state": "idle",
        "endsAt": None,
        "spool": None,
        "lowFilament": None,
        **rest,
    }


LUNA_UNCLEARED = printer(
    LUNA, "Luna", [{"code": "not_cleared", "words": "Plate not cleared"}], state="awaiting_clear"
)
MITTENS_PRINTING = printer(
    MITTENS,
    "Mittens",
    [{"code": "printing", "words": "Printing"}],
    state="printing",
    endsAt="2026-11-16T18:40:00.000Z",
)
TIGER_FREE = printer(TIGER, "Tiger", spool=ORANGE)
WHISKERS_BLOCKED = printer(
    WHISKERS,
    "Whiskers",
    [
        {
            "code": "print_blocked",
            "words": "Print block until 08:00",
            "until": "2026-11-17T08:00:00.000Z",
        }
    ],
)
PRINTERS = [LUNA_UNCLEARED, MITTENS_PRINTING, TIGER_FREE, WHISKERS_BLOCKED]


def lookup(**rest):
    return {"linked": None, "proposed": None, "plates": PLATES, "printers": PRINTERS, "oneOff": None, **rest}


def data_of(lookup_=None, language="en", can_confirm=True, can_start=True, print_once=True):
    html = plugin.window_html(
        language,
        "Cat wand",
        "#1",
        lookup() if lookup_ is None else lookup_,
        can_confirm=can_confirm,
        can_start=can_start,
        can_upload=True if print_once else None,
        tz=UTC,
    )
    return window_data(html)


class PrinterLineTest(unittest.TestCase):
    def line(self, printer_, language="en"):
        return plugin.printer_line(language, printer_, tz=UTC)

    def test_a_free_printer_names_its_spool_and_what_is_left(self):
        self.assertEqual(self.line(TIGER_FREE), "Free · PLA orange, about 640 g left")
        self.assertEqual(self.line(TIGER_FREE, "uk"), "Вільний · PLA orange, лишилось близько 640 г")

    def test_a_spoolman_spool_goes_by_its_filament_name(self):
        spool = {"material": "PLA", "colour": "FF8800", "name": "Cat PLA Orange", "remainingG": 812.4}
        self.assertEqual(self.line(printer(TIGER, "Tiger", spool=spool)), "Free · Cat PLA Orange, about 812 g left")
        spool = {**spool, "name": "Orange"}
        self.assertEqual(self.line(printer(TIGER, "Tiger", spool=spool)), "Free · PLA Orange, about 812 g left")
        spool = {**spool, "name": None}
        self.assertEqual(self.line(printer(TIGER, "Tiger", spool=spool)), "Free · PLA, about 812 g left")

    def test_a_free_printer_without_a_spool_or_a_weight(self):
        self.assertEqual(self.line(printer(TIGER, "Tiger")), "Free")
        unknown = {**ORANGE, "remainingG": None}
        self.assertEqual(self.line(printer(TIGER, "Tiger", spool=unknown)), "Free · PLA orange")

    def test_too_little_filament_warns_and_leaves_the_printer_free(self):
        low = printer(
            TIGER,
            "Tiger",
            spool={**ORANGE, "remainingG": 30},
            lowFilament={"neededG": 45.2, "remainingG": 30},
        )
        self.assertEqual(self.line(low), "Free · PLA orange, about 30 g left, the file needs 45 g")
        self.assertEqual(
            self.line(low, "uk"), "Вільний · PLA orange, лишилось близько 30 г, файлу потрібно 45 г"
        )

    def test_a_printer_that_cannot_start_says_why_in_the_farms_words(self):
        self.assertEqual(self.line(LUNA_UNCLEARED), "Plate not cleared")
        self.assertEqual(self.line(WHISKERS_BLOCKED), "Print block until 08:00")

    def test_a_printing_printer_says_until_when_in_the_windows_own_words(self):
        self.assertEqual(self.line(MITTENS_PRINTING), "Printing, until 18:40")
        self.assertEqual(self.line(MITTENS_PRINTING, "uk"), "Друкує, до 18:40")
        uk = {**MITTENS_PRINTING, "refusals": [{"code": "printing", "words": "Друкує"}]}
        self.assertEqual(self.line(uk), "Printing, until 18:40")
        self.assertEqual(self.line({**MITTENS_PRINTING, "endsAt": None}), "Printing")


class WindowDataTest(unittest.TestCase):
    def test_print_once_lists_the_printers_and_greys_the_ones_that_cannot_start(self):
        data = data_of()
        self.assertTrue(data["printOnce"])
        self.assertEqual(
            data["printers"],
            [
                {"id": LUNA, "name": "Luna", "line": "Plate not cleared", "enabled": False, "button": "Print on Luna"},
                {"id": MITTENS, "name": "Mittens", "line": "Printing, until 18:40", "enabled": False, "button": "Print on Mittens"},
                {"id": TIGER, "name": "Tiger", "line": "Free · PLA orange, about 640 g left", "enabled": True, "button": "Print on Tiger"},
                {"id": WHISKERS, "name": "Whiskers", "line": "Print block until 08:00", "enabled": False, "button": "Print on Whiskers"},
            ],
        )
        self.assertEqual(data["strings"]["print_once"], "Print once")
        self.assertEqual(data["strings"]["pick_on_farm"], "Pick on the farm")
        self.assertEqual(data["strings"]["send"], "Send")

    def test_the_ukrainian_window(self):
        data = data_of(language="uk")
        self.assertEqual(data["printers"][2]["button"], "Надрукувати на Tiger")
        strings = data["strings"]
        self.assertEqual(strings["print_once"], "Надрукувати один раз")
        self.assertEqual(
            strings["print_once_hint"], "Без плити й деталей. Файл лишиться на фермі серед разових файлів."
        )
        self.assertEqual(strings["pick_on_farm"], "Вибрати на фермі")
        self.assertEqual(
            strings["pick_on_farm_hint"], "Файл чекатиме серед разових файлів, звідти його запустить людина."
        )
        self.assertEqual(strings["service_plate"], "Сервісна плита, без деталей")

    def test_without_the_right_to_start_prints_only_pick_on_the_farm(self):
        data = data_of(can_start=False)
        self.assertTrue(data["printOnce"])
        self.assertEqual(data["printers"], [])
        self.assertEqual(data["chosenPrinter"], "pick")

    def test_a_farm_before_one_off_files_has_no_print_once(self):
        data = data_of(lookup_={"linked": None, "proposed": None, "plates": PLATES}, print_once=False)
        self.assertFalse(data["printOnce"])
        self.assertEqual(data["chosen"], "farm")

    def test_without_files_confirm_no_plates_and_decide_on_the_farm_first(self):
        data = data_of(
            lookup(proposed={"plateId": WANDS, "plateName": "Wand handles x4"}), can_confirm=False
        )
        self.assertFalse(data["canConfirm"])
        self.assertEqual(data["offered"], [])
        self.assertEqual(data["chosen"], "farm")

    def test_without_a_remembered_choice_print_once_starts_on_the_first_free_printer(self):
        data = data_of()
        self.assertEqual(data["chosen"], "farm")
        self.assertEqual(data["chosenPrinter"], TIGER)

    def test_opens_on_the_remembered_printer_when_it_can_start(self):
        data = data_of(lookup(oneOff={"printerId": TIGER}))
        self.assertEqual((data["chosen"], data["chosenPrinter"]), ("once", TIGER))

    def test_a_remembered_printer_that_cannot_start_gives_way_to_the_first_that_can(self):
        for remembered in (LUNA, "4b0d9f0e-cafe-4a7e-9b1e-0000000000ff"):
            data = data_of(lookup(oneOff={"printerId": remembered}))
            self.assertEqual((data["chosen"], data["chosenPrinter"]), ("once", TIGER))

    def test_with_no_printer_free_it_opens_on_pick_on_the_farm(self):
        data = data_of(lookup(printers=[LUNA_UNCLEARED, MITTENS_PRINTING], oneOff={"printerId": LUNA}))
        self.assertEqual((data["chosen"], data["chosenPrinter"]), ("once", "pick"))

    def test_a_remembered_pick_on_the_farm_opens_on_it(self):
        data = data_of(lookup(oneOff={"printerId": None}))
        self.assertEqual((data["chosen"], data["chosenPrinter"]), ("once", "pick"))

    def test_the_link_wins_over_a_remembered_print_once(self):
        linked = {"id": "link-1", "plateId": WANDS, "plateName": "Wand handles x4"}
        data = data_of(lookup(linked=linked, oneOff={"printerId": TIGER}))
        self.assertEqual(data["chosen"], f"plate:{WANDS}")


class SessionFieldsTest(unittest.TestCase):
    def test_print_once_on_a_printer_remembers_it_and_drops_the_plate_boxes(self):
        answer = {"choice": "once", "printerId": TIGER, "autoVersion": True, "remember": False}
        self.assertEqual(
            plugin.session_fields(answer), {"oneOff": {"printerId": TIGER}, "remember": True}
        )

    def test_pick_on_the_farm_sends_no_printer(self):
        for printer_id in (None, ""):
            answer = {"choice": "once", "printerId": printer_id}
            self.assertEqual(
                plugin.session_fields(answer), {"oneOff": {"printerId": None}, "remember": True}
            )

    def test_a_service_plate_goes_with_a_new_plate_only(self):
        answer = {"choice": "new", "newPlateName": "Bed wipe", "service": True, "autoVersion": False, "remember": True}
        self.assertEqual(
            plugin.session_fields(answer),
            {"target": {"newPlateName": "Bed wipe"}, "servicePlate": True, "autoVersion": False, "remember": True},
        )
        answer = {"choice": "plate", "plateId": WANDS, "service": True, "autoVersion": True, "remember": True}
        self.assertNotIn("servicePlate", plugin.session_fields(answer))
        answer = {"choice": "new", "newPlateName": "Bed wipe", "autoVersion": False, "remember": True}
        self.assertNotIn("servicePlate", plugin.session_fields(answer))


class FilamentTest(unittest.TestCase):
    def test_the_grams_of_each_filament_come_from_the_slice_info(self):
        with tempfile.TemporaryDirectory() as folder:
            path = gcode_3mf(
                os.path.join(folder, "a.gcode.3mf"),
                {1: b"G28\n", 2: b"G28\n"},
                filament_g={1: [45.2, 3.5], 2: [12.0]},
            )
            import zipfile

            with zipfile.ZipFile(path) as archive:
                self.assertEqual(plugin.plate_filament_g(archive, 1), [45.2, 3.5])
                self.assertEqual(plugin.plate_filament_g(archive, 2), [12.0])
            bare = gcode_3mf(os.path.join(folder, "b.gcode.3mf"), {1: b"G28\n"})
            with zipfile.ZipFile(bare) as archive:
                self.assertIsNone(plugin.plate_filament_g(archive, 1))


class PrintOnceSendTest(unittest.TestCase):
    def setUp(self):
        orca.reset()
        self.farm = FakeFarm(part_bytes=8192)
        self.addCleanup(self.farm.close)
        self.farm.can_confirm = True
        self.farm.can_upload = True
        self.farm.can_start = True
        self.farm.lookup = lookup()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name
        self.agent = plugin.PlasticBarrelAgent()
        self.agent.work_dir = os.path.join(self.dir, "outgoing")
        self.agent.sleep = lambda seconds: None
        self.opened_urls = []
        self.agent.open_url = self.opened_urls.append
        self.addCleanup(self.agent.on_unload)
        self.record = Recorder()
        self.agent.set_on_local_connect_fn(self.record.fn("local_connect"))
        self.agent.set_queue_on_main_fn(lambda task: task())
        orca.host.bundle = orca.FakeBundle(
            {"print_host": self.farm.print_host, "printhost_port": "", "printhost_apikey": KEY}
        )
        self.source = gcode_3mf(
            os.path.join(self.dir, "Cat wand.gcode.3mf"),
            {1: HANDLE_GCODE},
            objects={1: HANDLES},
            filament_g={1: [40.0, 5.2]},
        )

    def connect(self):
        params = pa.PrinterConnectionParams(
            dev_id="farm", host="127.0.0.1", port=str(self.farm.port), password=KEY
        )
        self.agent.connect_printer(params)
        self.assertTrue(self.record.connected.wait(5))

    def send(self, job="Cat wand.gcode.3mf"):
        params = pa.PrintParams(filename=self.source, project_name=job, plate_index=1)
        return self.agent.start_send_gcode_to_sdcard(params, lambda *a: None, lambda: False, None)

    def opened(self) -> dict:
        [session] = [s for s in self.farm.sessions.values() if "project_for" not in s]
        return {k: v for k, v in session.items() if k not in ("bytes", "state", "polls", "id", "plain", "result", "error", "name", "sizeBytes", "plainSizeBytes", "encoding", "print")}

    def started(self, **start):
        return {
            "kind": "one_off",
            "uploadId": UPLOAD,
            "start": {
                "printerId": TIGER,
                "printerName": "Tiger",
                "runId": RUN,
                "waitingForPower": False,
                "refusals": [],
                **start,
            },
        }

    def test_print_on_tiger_starts_there_and_says_so(self):
        self.connect()
        self.farm.result = self.started()
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER, "autoVersion": True, "remember": False}
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.farm.lookups[0]["filamentG"], [40.0, 5.2])
        # The farm words the printers and the start in the window's language.
        self.assertEqual(self.farm.lookups[0]["language"], "en")
        self.assertEqual(
            self.opened(),
            {
                "slicerPlate": {"projectName": "Cat wand", "plateKey": "#1"},
                "oneOff": {"printerId": TIGER},
                "remember": True,
                "language": "en",
            },
        )
        [notice] = orca.host.ui.notifications
        self.assertEqual(notice["text"], "Cat wand.gcode: starting on Tiger")
        self.assertEqual(notice["level"], "regular")
        self.assertEqual(notice["hyper_text"], "Open the farm")
        notice["on_click"]()
        self.assertEqual(self.opened_urls, [f"http://127.0.0.1:{self.farm.port}/"])
        # The one-off file keeps the project for the version a link makes later.
        self.assertEqual(len(orca.host.the_plater.exports), 1)
        [project] = [s for s in self.farm.sessions.values() if "project_for" in s]
        self.assertEqual(project["project_for"], f"uploads/{UPLOAD}")
        self.assertEqual(project["name"], "Cat wand.3mf")

    def test_a_send_without_a_name_finds_and_remembers_no_choice(self):
        self.connect()
        self.farm.result = self.started()
        self.farm.lookup = lookup(oneOff={"printerId": TIGER})
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER}
        self.assertEqual(self.send(job=".gcode.3mf"), 0)
        self.assertEqual(window_data(orca.host.ui.windows[0]["html"])["chosen"], "farm")
        self.assertEqual(self.opened(), {"oneOff": {"printerId": TIGER}, "language": "en"})

    def test_a_refused_start_says_why_and_that_the_file_waits(self):
        self.connect()
        self.farm.result = self.started(
            runId=None, refusals=[{"code": "not_cleared", "words": "Plate not cleared"}]
        )
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER}
        self.assertEqual(self.send(), 0)
        [notice] = orca.host.ui.notifications
        self.assertEqual(notice["text"], "Tiger: plate not cleared. The file waits among one-off files.")
        self.assertEqual(notice["level"], "warning")
        self.assertEqual(notice["hyper_text"], "Open the farm")

    def test_a_printer_the_farm_does_not_know(self):
        self.connect()
        self.farm.result = self.started(
            printerName=None,
            runId=None,
            refusals=[{"code": "printer_not_found", "words": "Printer not found"}],
        )
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER}
        self.assertEqual(self.send(), 0)
        self.assertEqual(
            [n["text"] for n in orca.host.ui.notifications],
            ["Printer not found. The file waits among one-off files."],
        )

    def test_a_start_that_waits_for_power_says_so(self):
        self.connect()
        self.farm.result = self.started(waitingForPower=True)
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER}
        self.assertEqual(self.send(), 0)
        self.assertEqual(
            [n["text"] for n in orca.host.ui.notifications],
            ["Cat wand.gcode: starts on Tiger by itself when power is free"],
        )

    def test_pick_on_the_farm_says_the_file_waits_among_one_off_files(self):
        self.connect()
        self.farm.result = {"kind": "one_off", "uploadId": UPLOAD, "start": None}
        orca.host.ui.answer = {"choice": "once", "printerId": None}
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.opened()["oneOff"], {"printerId": None})
        [notice] = orca.host.ui.notifications
        self.assertEqual(notice["text"], "Cat wand.gcode waits among one-off files")
        self.assertEqual(notice["hyper_text"], "Open the farm")

    def test_the_notifications_in_ukrainian(self):
        orca.host.app_language = "uk_UA"
        self.connect()
        self.farm.result = self.started()
        orca.host.ui.answer = {"choice": "once", "printerId": TIGER}
        self.assertEqual(self.send(), 0)
        self.assertEqual(
            [n["text"] for n in orca.host.ui.notifications], ["Cat wand.gcode: запускається на Tiger"]
        )
        self.assertEqual(self.farm.lookups[0]["language"], "uk")
        self.assertEqual(self.opened()["language"], "uk")

    def test_only_files_upload_gets_the_window_with_print_once(self):
        self.farm.can_confirm = False
        self.farm.can_start = False
        self.farm.lookup = lookup(printers=[])
        self.connect()
        self.farm.result = {"kind": "one_off", "uploadId": UPLOAD, "start": None}
        orca.host.ui.answer = {"choice": "once", "printerId": None}
        self.assertEqual(self.send(), 0)
        data = window_data(orca.host.ui.windows[0]["html"])
        self.assertFalse(data["canConfirm"])
        self.assertTrue(data["printOnce"])
        self.assertEqual(data["printers"], [])
        self.assertEqual(self.opened()["oneOff"], {"printerId": None})
        self.assertNotIn("target", self.opened())

    def test_whoever_may_not_upload_gets_no_window(self):
        self.farm.can_confirm = False
        self.farm.can_upload = False
        self.connect()
        self.assertEqual(self.send(), 0)
        self.assertEqual(orca.host.ui.windows, [])
        self.assertEqual(self.farm.lookups, [])

    def test_a_service_plate_from_the_window(self):
        self.connect()
        self.farm.result = {"kind": "waiting", "uploadId": UPLOAD}
        orca.host.ui.answer = {
            "choice": "new",
            "newPlateName": "Bed wipe",
            "service": True,
            "autoVersion": False,
            "remember": True,
        }
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.opened()["servicePlate"], True)
        self.assertEqual(self.opened()["target"], {"newPlateName": "Bed wipe"})


def happy_dom() -> str | None:
    """The DOM the web app tests with, when the repository's packages are installed."""
    here = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(here, "..", "..", "web", "node_modules", "happy-dom", "lib", "index.js")
    return os.path.realpath(path) if os.path.isfile(path) else None


DRIVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "window_driver.mjs")


@unittest.skipIf(shutil.which("node") is None or happy_dom() is None, "needs node and happy-dom")
class WindowScriptTest(unittest.TestCase):
    """The window's own script, run in a DOM: what shows and what it answers."""

    def run_window(self, data_html: str, steps: list) -> dict:
        done = subprocess.run(
            ["node", DRIVER, happy_dom()],
            input=json.dumps({"html": data_html, "steps": steps}),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def html(self, lookup_=None, can_confirm=True, **rest):
        return plugin.window_html(
            "en", "Cat wand", "#1", lookup() if lookup_ is None else lookup_,
            can_confirm=can_confirm, can_start=True, can_upload=True, tz=UTC, **rest,
        )

    def test_print_once_hides_the_boxes_and_names_the_printer_on_the_button(self):
        state = self.run_window(self.html(), [["click", "input[name=choice][value=once]"]])
        self.assertEqual(state["send"], "Print on Tiger")
        self.assertIn("once-sub", state["visible"])
        self.assertNotIn("boxes", state["visible"])
        self.assertEqual(
            [(r["value"], r["disabled"]) for r in state["printers"]],
            [(LUNA, True), (MITTENS, True), (TIGER, False), (WHISKERS, True), ("pick", False)],
        )

    def test_pick_on_the_farm_says_send_and_answers_no_printer(self):
        state = self.run_window(
            self.html(),
            [["click", "input[name=choice][value=once]"], ["click", "input[name=printer][value=pick]"], ["submit"]],
        )
        self.assertEqual(state["send"], "Send")
        self.assertEqual(state["answer"], {"choice": "once", "printerId": None})

    def test_print_on_tiger_answers_tiger(self):
        state = self.run_window(self.html(lookup(oneOff={"printerId": TIGER})), [["submit"]])
        self.assertEqual(state["answer"], {"choice": "once", "printerId": TIGER})

    def test_a_new_plate_shows_the_boxes_and_the_service_box(self):
        state = self.run_window(
            self.html(),
            [["click", "input[name=choice][value=new]"], ["click", "#service"], ["submit"]],
        )
        self.assertEqual(state["send"], "Send")
        self.assertIn("boxes", state["visible"])
        self.assertIn("service-row", state["visible"])
        self.assertNotIn("once-sub", state["visible"])
        self.assertEqual(state["answer"]["choice"], "new")
        self.assertTrue(state["answer"]["service"])
        self.assertEqual(state["answer"]["newPlateName"], "Cat wand")

    def test_remember_hides_when_the_send_names_no_project(self):
        steps = [["click", "input[name=choice][value=new]"]]
        self.assertIn("remember-row", self.run_window(self.html(), steps)["visible"])
        state = self.run_window(self.html(can_remember=False), steps)
        self.assertIn("auto-row", state["visible"])
        self.assertNotIn("remember-row", state["visible"])

    def test_without_files_confirm_only_decide_on_the_farm_and_print_once(self):
        state = self.run_window(self.html(lookup(printers=[]), can_confirm=False), [])
        self.assertEqual(state["choices"], ["farm", "once"])
        self.assertNotIn("boxes", state["visible"])


if __name__ == "__main__":
    unittest.main()
