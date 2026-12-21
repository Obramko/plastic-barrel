"""Release 2: the slicer plate a send comes from, and the window that asks where it goes."""

import json
import os
import re
import tempfile
import unittest
import zipfile

from support import HANDLE_GCODE, KEY, FakeFarm, gcode_3mf, orca, plugin
from test_agent import Recorder

pa = orca.printer_agent

HANDLES = ["handle.stl", "handle.stl", "handle.stl", "handle.stl"]
WANDS = "4b0d9f0e-cafe-4a7e-9b1e-0000000000a1"
HOLLOW = "4b0d9f0e-cafe-4a7e-9b1e-0000000000a2"
PLATES = [
    {"id": WANDS, "name": "Wand handles x4", "newestVersion": 3},
    {"id": HOLLOW, "name": "Wand handles x4 hollow", "newestVersion": 1},
]


def window_data(html: str) -> dict:
    """What the window was told: the JSON the page renders itself from."""
    found = re.search(r'<script id="pb-data" type="application/json">(.*?)</script>', html, re.S)
    assert found is not None, "the window carries its data"
    return json.loads(found.group(1).replace("<\\/", "</"))


class SlicerPlateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name

    def read(self, path: str, plate: int):
        with zipfile.ZipFile(path) as archive:
            return plugin.slicer_plate(archive, plate)

    def test_an_unnamed_plate_is_known_by_its_number_with_its_objects(self):
        path = gcode_3mf(
            os.path.join(self.dir, "a.gcode.3mf"),
            {1: b"G28\n", 2: b"G28\n"},
            objects={1: HANDLES, 2: ["clip.stl"]},
        )
        self.assertEqual(self.read(path, 1), ("#1", HANDLES))
        self.assertEqual(self.read(path, 2), ("#2", ["clip.stl"]))

    def test_a_named_plate_is_known_by_its_name(self):
        path = gcode_3mf(
            os.path.join(self.dir, "b.gcode.3mf"),
            {1: b"G28\n"},
            names={1: "Feather clips"},
            objects={1: ["clip.stl", "clip.stl"]},
        )
        self.assertEqual(self.read(path, 1), ("Feather clips", ["clip.stl", "clip.stl"]))

    def test_a_file_without_the_settings_is_plate_number_and_no_objects(self):
        path = os.path.join(self.dir, "c.gcode.3mf")
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("Metadata/plate_1.gcode", "G28\n")
        self.assertEqual(self.read(path, 1), ("#1", []))

    def test_the_project_name_is_the_job_name(self):
        self.assertEqual(plugin.project_name("Cat wand.gcode.3mf", "/tmp/x.gcode.3mf"), "Cat wand")
        self.assertEqual(plugin.project_name("Cat wand", "/tmp/x.gcode.3mf"), "Cat wand")

    def test_a_job_without_a_name_names_no_project(self):
        # OrcaSlicer loses a name its locale cannot write: Send then passes the suffix alone and
        # Print an empty name.
        for job in ("", "  ", ".gcode.3mf", ".3mf"):
            self.assertFalse(plugin.names_project(job), job)
        for job in ("Cat wand.gcode.3mf", "Cat wand", "Котяча вудка.gcode.3mf", "print.gcode.3mf"):
            self.assertTrue(plugin.names_project(job), job)


class WindowTest(unittest.TestCase):
    def setUp(self):
        orca.reset()
        self.farm = FakeFarm(part_bytes=8192)
        self.addCleanup(self.farm.close)
        self.farm.can_confirm = True
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name
        self.agent = plugin.PlasticBarrelAgent()
        self.agent.work_dir = os.path.join(self.dir, "outgoing")
        self.agent.sleep = lambda seconds: None
        self.addCleanup(self.agent.on_unload)
        self.record = Recorder()
        self.agent.set_on_local_connect_fn(self.record.fn("local_connect"))
        self.agent.set_queue_on_main_fn(lambda task: task())
        orca.host.bundle = orca.FakeBundle(
            {"print_host": self.farm.print_host, "printhost_port": "", "printhost_apikey": KEY}
        )
        self.source = gcode_3mf(
            os.path.join(self.dir, "Cat wand.gcode.3mf"), {1: HANDLE_GCODE}, objects={1: HANDLES}
        )
        params = pa.PrinterConnectionParams(
            dev_id="farm", host="127.0.0.1", port=str(self.farm.port), password=KEY
        )
        self.agent.connect_printer(params)
        self.assertTrue(self.record.connected.wait(5))

    def send(self, cancel=lambda: False, job="Cat wand.gcode.3mf"):
        params = pa.PrintParams(filename=self.source, project_name=job, plate_index=1)
        return self.agent.start_send_gcode_to_sdcard(params, lambda *a: None, cancel, None)

    def opened(self) -> dict:
        """The body the plugin opened its one session with."""
        gcode = [s for s in self.farm.sessions.values() if "project_for" not in s]
        self.assertEqual(len(gcode), 1)
        session = gcode[0]
        return {k: v for k, v in session.items() if k not in ("bytes", "state", "polls", "id", "plain", "result", "error")}

    def test_first_send_without_a_link_proposes_the_farms_plate_and_sends_the_choice(self):
        self.farm.lookup = {
            "linked": None,
            "proposed": {"plateId": WANDS, "plateName": "Wand handles x4"},
            "plates": PLATES,
        }
        orca.host.ui.answer = {"choice": "plate", "plateId": WANDS, "autoVersion": True, "remember": True}
        self.assertEqual(self.send(), 0)
        self.assertEqual(
            self.farm.lookups,
            [
                {
                    "projectName": "Cat wand",
                    "plateKey": "#1",
                    "fileName": "Cat wand.gcode",
                    "objects": HANDLES,
                }
            ],
        )
        [window] = orca.host.ui.windows
        self.assertEqual(window["style"], orca.host.ui.WINDOW_MODAL)
        data = window_data(window["html"])
        self.assertEqual(data["title"], "Where does plate 1 of “Cat wand” go?")
        self.assertEqual(data["chosen"], f"plate:{WANDS}")
        self.assertTrue(data["showRemember"])
        self.assertEqual(
            self.opened(),
            {
                **{k: self.opened()[k] for k in ("name", "sizeBytes", "plainSizeBytes", "encoding", "print")},
                "slicerPlate": {"projectName": "Cat wand", "plateKey": "#1"},
                "target": {"plateId": WANDS},
                "autoVersion": True,
                "remember": True,
            },
        )

    def test_a_linked_send_chooses_the_linked_plate_and_hides_remember(self):
        self.farm.lookup = {
            "linked": {"id": "link-1", "plateId": WANDS, "plateName": "Wand handles x4"},
            "proposed": None,
            "plates": PLATES,
        }
        orca.host.ui.answer = {"choice": "plate", "plateId": WANDS, "autoVersion": True, "remember": True}
        self.assertEqual(self.send(), 0)
        data = window_data(orca.host.ui.windows[0]["html"])
        self.assertEqual(data["chosen"], f"plate:{WANDS}")
        self.assertEqual(data["linked"], {"id": "link-1", "plateId": WANDS, "plateName": "Wand handles x4"})
        self.assertFalse(data["showRemember"])

    def test_another_plate_without_remember_is_for_this_send_only(self):
        self.farm.lookup = {
            "linked": {"id": "link-1", "plateId": WANDS, "plateName": "Wand handles x4"},
            "proposed": None,
            "plates": PLATES,
        }
        orca.host.ui.answer = {"choice": "plate", "plateId": HOLLOW, "autoVersion": True, "remember": False}
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.opened()["target"], {"plateId": HOLLOW})
        self.assertFalse(self.opened()["remember"])

    def test_a_new_plate_sends_its_name(self):
        orca.host.ui.answer = {
            "choice": "new",
            "newPlateName": "  Wand handles x4 hollow ",
            "autoVersion": True,
            "remember": False,
        }
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.opened()["target"], {"newPlateName": "Wand handles x4 hollow"})

    def test_decide_on_the_farm_sends_the_slicer_plate_only(self):
        orca.host.ui.answer = {"choice": "farm", "autoVersion": True, "remember": True}
        self.assertEqual(self.send(), 0)
        body = self.opened()
        self.assertEqual(body["slicerPlate"], {"projectName": "Cat wand", "plateKey": "#1"})
        self.assertNotIn("target", body)
        self.assertNotIn("remember", body)

    def test_escape_cancels_the_send(self):
        orca.host.ui.answer = None
        self.assertEqual(self.send(), plugin.ERR_CANCELED)
        self.assertEqual(self.farm.sessions, {})
        self.assertEqual(os.listdir(self.agent.work_dir) if os.path.isdir(self.agent.work_dir) else [], [])

    def test_cancelling_in_orcaslicer_closes_the_window(self):
        orca.host.ui.answer = "wait"
        calls = {"n": 0}

        def cancel():
            calls["n"] += 1
            return calls["n"] > 3

        self.assertEqual(self.send(cancel), plugin.ERR_CANCELED)
        self.assertEqual(orca.host.ui.closed_windows, 1)
        self.assertEqual(self.farm.sessions, {})

    def test_without_files_confirm_no_window_and_the_slicer_plate_goes_along(self):
        self.farm.can_confirm = False
        self.agent.refresh_info()
        self.assertEqual(self.send(), 0)
        self.assertEqual(orca.host.ui.windows, [])
        self.assertEqual(self.farm.lookups, [])
        body = self.opened()
        self.assertEqual(body["slicerPlate"], {"projectName": "Cat wand", "plateKey": "#1"})
        self.assertNotIn("target", body)

    def test_a_farm_without_lookup_sends_without_a_window(self):
        self.farm.lookup = None
        self.assertEqual(self.send(), 0)
        self.assertEqual(orca.host.ui.windows, [])
        self.assertEqual(self.opened()["slicerPlate"], {"projectName": "Cat wand", "plateKey": "#1"})

    def test_a_send_without_a_name_finds_and_remembers_no_link(self):
        """Every project OrcaSlicer loses the name of would share one link."""
        self.farm.lookup = {
            "linked": {"id": "link-1", "plateId": HOLLOW, "plateName": "Wand handles x4 hollow"},
            "proposed": {"plateId": WANDS, "plateName": "Wand handles x4"},
            "plates": PLATES,
        }
        orca.host.ui.answer = {"choice": "plate", "plateId": WANDS, "autoVersion": True, "remember": True}
        for job in (".gcode.3mf", ""):
            with self.subTest(job=job):
                orca.host.ui.windows.clear()
                self.farm.sessions.clear()
                self.assertEqual(self.send(job=job), 0)
                data = window_data(orca.host.ui.windows[0]["html"])
                self.assertIsNone(data["linked"])
                self.assertEqual([plate["plateId"] for plate in data["offered"]], [WANDS])
                self.assertEqual(data["chosen"], f"plate:{WANDS}")
                self.assertFalse(data["canRemember"])
                self.assertFalse(data["showRemember"])
                body = self.opened()
                self.assertEqual(body["target"], {"plateId": WANDS})
                self.assertTrue(body["autoVersion"])
                self.assertNotIn("slicerPlate", body)
                self.assertNotIn("remember", body)

    def test_a_name_orcaslicer_lost_comes_from_the_projects_file(self):
        """A saved project keeps its links: its file's name, with the plate as OrcaSlicer adds it."""
        orca.host.the_plater.path = "/home/whiskers/Кіт/Котяча вудка.3mf"
        two = {1: HANDLE_GCODE, 2: HANDLE_GCODE}
        cases = [
            ({1: HANDLE_GCODE}, {}, "Котяча вудка", "#1"),
            (two, {}, "Котяча вудка_plate_1", "#1"),
            (two, {1: "Руків’я"}, "Котяча вудка_Руків’я", "Руків’я"),
            (two, {1: "Руків’я: [ліве/праве]"}, "Котяча вудка_Руків’я лівеправе", "Руків’я: [ліве/праве]"),
        ]
        orca.host.ui.answer = {"choice": "plate", "plateId": WANDS, "autoVersion": True, "remember": True}
        for plates, names, project, key in cases:
            for job in (".gcode.3mf", ""):
                with self.subTest(project=project, job=job):
                    self.farm.sessions.clear()
                    self.farm.lookups.clear()
                    orca.host.ui.windows.clear()
                    gcode_3mf(self.source, plates, names=names, objects={1: HANDLES})
                    self.assertEqual(self.send(job=job), 0)
                    self.assertEqual(self.farm.lookups[0]["projectName"], project)
                    self.assertEqual(self.farm.lookups[0]["fileName"], f"{project}.gcode")
                    self.assertTrue(window_data(orca.host.ui.windows[0]["html"])["canRemember"])
                    body = self.opened()
                    self.assertEqual(body["name"], f"{project}.gcode")
                    self.assertEqual(body["slicerPlate"], {"projectName": project, "plateKey": key})
                    self.assertTrue(body["remember"])

    def test_a_name_orcaslicer_gave_wins_over_the_projects_file(self):
        orca.host.the_plater.path = "/home/whiskers/Laser mouse.3mf"
        orca.host.ui.answer = {"choice": "farm"}
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.opened()["slicerPlate"]["projectName"], "Cat wand")

    def test_a_project_path_orcaslicer_cannot_tell_leaves_the_send_nameless(self):
        orca.host.the_plater.path = None
        orca.host.ui.answer = {"choice": "farm"}
        self.assertEqual(self.send(job=".gcode.3mf"), 0)
        self.assertEqual(self.opened()["name"], "print.gcode")
        self.assertNotIn("slicerPlate", self.opened())

    def test_a_send_without_a_name_leaves_the_slicer_plate_out_for_the_farm_too(self):
        orca.host.ui.answer = {"choice": "farm", "autoVersion": True, "remember": True}
        self.assertEqual(self.send(job=".gcode.3mf"), 0)
        self.assertNotIn("slicerPlate", self.opened())

    def test_a_send_without_a_name_or_a_window_leaves_the_slicer_plate_out(self):
        self.farm.can_confirm = False
        self.agent.refresh_info()
        self.assertEqual(self.send(job=".gcode.3mf"), 0)
        self.assertEqual(orca.host.ui.windows, [])
        self.assertNotIn("slicerPlate", self.opened())

    def test_every_window_string_has_a_ukrainian_text(self):
        self.assertEqual(set(plugin.STRINGS["en"]), set(plugin.STRINGS["uk"]))


if __name__ == "__main__":
    unittest.main()
