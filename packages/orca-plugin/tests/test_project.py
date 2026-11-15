"""Release 3: the project goes with the gcode."""

import json
import os
import tempfile
import threading
import unittest

from support import HANDLE_GCODE, KEY, FakeFarm, gcode_3mf, orca, plugin
from test_agent import Recorder

pa = orca.printer_agent

VERSION_ID = "4b0d9f0e-cafe-4a7e-9b1e-0000000000b4"


class ProjectTest(unittest.TestCase):
    def setUp(self):
        orca.reset()
        self.farm = FakeFarm(part_bytes=8192)
        self.addCleanup(self.farm.close)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name
        self.agent = plugin.PlasticBarrelAgent()
        self.agent.work_dir = os.path.join(self.dir, "outgoing")
        self.agent.sleep = lambda seconds: None
        self.addCleanup(self.agent.on_unload)
        self.record = Recorder()
        self.agent.set_on_local_connect_fn(self.record.fn("local_connect"))
        # OrcaSlicer runs a queued task later on its UI thread: here, on a thread of its own.
        self.agent.set_queue_on_main_fn(
            lambda task: threading.Thread(target=task, name="orca-ui").start()
        )
        orca.host.bundle = orca.FakeBundle(
            {"print_host": self.farm.print_host, "printhost_port": "", "printhost_apikey": KEY}
        )
        self.source = gcode_3mf(os.path.join(self.dir, "Cat wand.gcode.3mf"), {1: HANDLE_GCODE})
        params = pa.PrinterConnectionParams(
            dev_id="farm", host="127.0.0.1", port=str(self.farm.port), password=KEY
        )
        self.agent.connect_printer(params)
        self.assertTrue(self.record.connected.wait(5))

    def send(self, cancel=lambda: False):
        params = pa.PrintParams(filename=self.source, project_name="Cat wand.gcode.3mf", plate_index=1)
        return self.agent.start_send_gcode_to_sdcard(params, lambda *a: None, cancel, None)

    def projects(self):
        return [s for s in self.farm.sessions.values() if "project_for" in s]

    def notices(self):
        return [n["text"] for n in orca.host.ui.notifications]

    def test_the_project_is_saved_on_the_ui_thread_and_goes_to_the_waiting_upload(self):
        self.assertEqual(self.send(), 0)
        [export] = orca.host.the_plater.exports
        self.assertEqual(export["thread"], "orca-ui")
        [project] = self.projects()
        self.assertEqual(project["project_for"], "uploads/4b0d9f0e-cafe-4a7e-9b1e-000000000001")
        self.assertEqual(project["name"], "Cat wand.3mf")
        self.assertEqual(project["accept"], "mismatch")
        self.assertEqual(project["bytes"][:4], b"PK\x03\x04")
        self.assertEqual(project["state"], "done")
        self.assertEqual(self.notices(), ["Waiting on the farm: Cat wand.gcode"])
        self.assertEqual(os.listdir(self.agent.work_dir), [])

    def test_the_project_goes_to_the_version_the_gcode_became(self):
        self.farm.result = {
            "kind": "version_added",
            "versionId": VERSION_ID,
            "plateName": "Wand handles x4",
            "versionNumber": 4,
        }
        self.assertEqual(self.send(), 0)
        [project] = self.projects()
        self.assertEqual(project["project_for"], f"plate-versions/{VERSION_ID}")

    def test_a_version_that_has_a_project_keeps_it_without_a_notice(self):
        self.farm.result = {
            "kind": "already",
            "versionId": VERSION_ID,
            "plateName": "Wand handles x4",
            "versionNumber": 3,
        }
        self.farm.project_open_error = (
            409,
            {"error": "The version has a project", "code": "project_exists"},
        )
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.notices(), ["This is version 3 of Wand handles x4 already"])

    def test_a_failed_export_sends_the_gcode_and_says_so(self):
        orca.host.the_plater.fail = "export_3mf_copy() needs the 3D view, which is not ready yet"
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.projects(), [])
        self.assertEqual(
            self.notices(),
            [
                "Waiting on the farm: Cat wand.gcode",
                "Sent the file; the project was not sent: "
                "export_3mf_copy() needs the 3D view, which is not ready yet",
            ],
        )
        self.assertEqual(os.listdir(self.agent.work_dir), [])

    def test_a_refused_project_leaves_the_gcode_and_says_why(self):
        self.farm.project_open_error = (
            413,
            {"error": "The file is larger than 104857600 bytes", "code": "file_too_large"},
        )
        self.assertEqual(self.send(), 0)
        self.assertIn(
            "Sent the file; the project was not sent: The file is larger than 104857600 bytes",
            self.notices(),
        )
        self.assertEqual(os.listdir(self.agent.work_dir), [])

    def test_an_export_that_takes_too_long_is_given_up(self):
        orca.host.the_plater.hang = True
        original = plugin.EXPORT_SECONDS
        plugin.EXPORT_SECONDS = 0.4
        self.addCleanup(setattr, plugin, "EXPORT_SECONDS", original)
        self.assertEqual(self.send(), 0)
        self.assertEqual(self.projects(), [])
        self.assertIn(
            "Sent the file; the project was not sent: "
            "OrcaSlicer did not save a copy of the project within a minute",
            self.notices(),
        )

    def test_the_setting_turns_it_off(self):
        self.assertEqual(self.agent.get_default_config(), {plugin.SEND_PROJECT: True})
        self.agent.save_config(json.dumps({plugin.SEND_PROJECT: False}))
        self.assertEqual(self.send(), 0)
        self.assertEqual(orca.host.the_plater.exports, [])
        self.assertEqual(self.projects(), [])

    def test_an_older_farm_gets_no_project(self):
        self.farm.info_status = 404
        self.agent.refresh_info()
        self.assertEqual(self.send(), 0)
        self.assertEqual(orca.host.the_plater.exports, [])


if __name__ == "__main__":
    unittest.main()
