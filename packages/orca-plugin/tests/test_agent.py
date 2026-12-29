"""The printer agent as OrcaSlicer drives it: connection, the device, Send and Print, notices."""

import json
import os
import tempfile
import threading
import unittest

from support import HANDLE_GCODE, KEY, FakeFarm, gcode_3mf, orca, plugin

pa = orca.printer_agent


class Recorder:
    """The callbacks OrcaSlicer hands an agent, keeping what they were called with."""

    def __init__(self):
        self.calls = {}
        self.connected = threading.Event()

    def fn(self, key):
        def call(*args):
            self.calls.setdefault(key, []).append(args)
            if key == "local_connect":
                self.connected.set()

        return call


class AgentTest(unittest.TestCase):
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
        self.opened = []
        self.agent.open_url = self.opened.append
        self.addCleanup(self.agent.on_unload)
        self.record = Recorder()
        for setter in (
            "set_on_ssdp_msg_fn",
            "set_on_local_connect_fn",
            "set_on_local_message_fn",
            "set_queue_on_main_fn",
        ):
            key = setter[len("set_on_") if setter.startswith("set_on_") else len("set_") : -len("_fn")]
            getattr(self.agent, setter)(self.record.fn(key) if key != "queue_on_main" else (lambda task: task()))
        orca.host.bundle = orca.FakeBundle(
            {"print_host": self.farm.print_host, "printhost_port": "", "printhost_apikey": KEY}
        )
        self.source = gcode_3mf(os.path.join(self.dir, "Cat wand.gcode.3mf"), {1: HANDLE_GCODE})

    def connect(self):
        dev_id = f"127.0.0.1:{self.farm.port}"
        params = pa.PrinterConnectionParams(
            dev_id=dev_id, host="127.0.0.1", port=str(self.farm.port), password=KEY
        )
        self.assertEqual(self.agent.connect_printer(params), 0)
        self.assertTrue(self.record.connected.wait(5))
        return dev_id

    def send(self, print_=False, cancel=lambda: False):
        updates = []
        params = pa.PrintParams(
            filename=self.source, project_name="Cat wand.gcode.3mf", plate_index=1
        )
        start = self.agent.start_local_print if print_ else self.agent.start_send_gcode_to_sdcard
        args = (params, lambda *a: updates.append(a), cancel)
        status = start(*args) if print_ else start(*args, None)
        return status, updates

    def notifications(self):
        return [n["text"] for n in orca.host.ui.notifications]

    def test_registers_one_agent_and_asks_for_threads_up_front(self):
        orca.capabilities.clear()
        orca.permission_requests.clear()
        plugin.PlasticBarrelPlugin().register_capabilities()
        self.assertEqual(orca.capabilities, [plugin.PlasticBarrelAgent])
        # The sliced file OrcaSlicer hands over lies in its own temporary folder, a new name each
        # time: one grant for the folder spares a refused send for every new file.
        self.assertEqual(
            orca.permission_requests,
            [{"threading": True, "fs_read": [plugin.orca_temp_folder() + "/*"]}],
        )

    def test_orcaslicer_keeps_its_working_files_in_a_folder_per_user(self):
        environment = {"TMPDIR": "/var/tmp/whiskers"}
        self.assertEqual(
            plugin.orca_temp_folder(environment, uid=1000, windows=False),
            "/var/tmp/whiskers/orcaslicer_1000/orcaslicer_model",
        )
        self.assertEqual(
            plugin.orca_temp_folder({}, uid=501, windows=False), "/tmp/orcaslicer_501/orcaslicer_model"
        )
        self.assertEqual(
            plugin.orca_temp_folder({"TMP": "C:\\Temp"}, uid=None, windows=True),
            "C:\\Temp/orcaslicer_model",
        )
        info = self.agent.get_agent_info()
        self.assertEqual((info.id, info.name, info.version), ("plastic-barrel", "Plastic Barrel", plugin.VERSION))

    def test_a_right_key_connects_one_device_named_after_the_profile(self):
        dev_id = self.connect()
        self.assertEqual(self.record.calls["local_connect"], [(0, dev_id, "")])
        [(announced,)] = self.record.calls["ssdp_msg"]
        device = json.loads(announced)
        self.assertEqual((device["dev_id"], device["dev_name"]), (dev_id, "Cat Tower 0.4 on the farm"))
        (message_dev, status) = self.record.calls["local_message"][0]
        self.assertEqual(message_dev, dev_id)
        pushed = json.loads(status)["print"]
        self.assertEqual((pushed["command"], pushed["sdcard"], pushed["home_flag"] >> 8), ("push_status", True, 1))
        self.assertEqual(self.notifications(), [])

    def test_a_wrong_key_fails_the_connection(self):
        orca.host.bundle.values["printhost_apikey"] = "not-the-key"
        dev_id = self.connect()
        [(status, failed_dev, message)] = self.record.calls["local_connect"]
        self.assertEqual((status, failed_dev), (1, dev_id))
        self.assertIn("refused the address or the key", message)

    def test_a_host_without_a_slicer_path_fails_the_connection(self):
        orca.host.bundle.values["print_host"] = f"127.0.0.1:{self.farm.port}"
        self.connect()
        [(status, _, message)] = self.record.calls["local_connect"]
        self.assertEqual(status, 1)
        self.assertIn("no farm address of its own", message)

    def test_the_connection_check_asks_the_farm_and_sends_nothing(self):
        self.connect()
        before = len(self.farm.requests)
        params = pa.PrintParams(filename="/tmp/verify", project_name="verify_job")
        self.assertEqual(self.agent.start_send_gcode_to_sdcard(params, None, None, None), 0)
        self.assertEqual([path for _, path in self.farm.requests[before:]], [f"/slicer/{plugin_segment()}/farm/info"])
        orca.host.bundle.values["printhost_apikey"] = "not-the-key"
        self.connect()
        self.assertNotEqual(self.agent.start_send_gcode_to_sdcard(params, None, None, None), 0)
        self.assertEqual(self.farm.sessions, {})

    def test_send_reports_progress_and_says_the_file_waits(self):
        self.connect()
        status, updates = self.send()
        self.assertEqual(status, 0)
        self.assertEqual(updates[0][0], plugin.STAGE_CREATE)
        stages = {(stage, message.split(" ")[0]) for stage, _, message in updates[1:]}
        self.assertEqual(stages, {(1, "Compressing"), (1, "Sending"), (1, "Reading")})
        session, project = self.farm.sessions.values()
        self.assertEqual(session["name"], "Cat wand.gcode")
        self.assertEqual(project["name"], "Cat wand.3mf")
        self.assertFalse(session["print"])
        [notice] = orca.host.ui.notifications
        self.assertEqual(notice["text"], "Waiting on the farm: Cat wand.gcode")
        self.assertEqual(notice["hyper_text"], "Open the farm")
        notice["on_click"]()
        self.assertEqual(self.opened, ["http://127.0.0.1:%d/" % self.farm.port])
        self.assertEqual(os.listdir(self.agent.work_dir), [])

    def test_print_sends_with_print_true(self):
        self.connect()
        status, _ = self.send(print_=True)
        self.assertEqual(status, 0)
        session = next(iter(self.farm.sessions.values()))
        self.assertTrue(session["print"])

    def test_a_new_version_and_an_existing_one_are_named(self):
        self.connect()
        self.farm.result = {"kind": "version_added", "plateName": "Wand handles x4", "versionNumber": 4}
        self.send()
        self.farm.result = {"kind": "already", "plateName": "Wand handles x4", "versionNumber": 3}
        self.send()
        self.assertEqual(
            self.notifications(),
            ["Wand handles x4: version 4, maps copied", "This is version 3 of Wand handles x4 already"],
        )
        self.assertTrue(all(n["hyper_text"] == "" for n in orca.host.ui.notifications))

    def test_a_farm_refusal_reaches_the_send_dialog(self):
        self.connect()
        self.farm.open_error = (
            413,
            {"error": "The file is larger than this farm takes (400 MiB)", "code": "file_too_large"},
        )
        status, updates = self.send()
        self.assertEqual(status, plugin.ERR_UPLOAD_FAILED)
        self.assertEqual(
            updates[-1],
            (plugin.STAGE_ERROR, plugin.ERR_UPLOAD_FAILED, "The file is larger than this farm takes (400 MiB)"),
        )
        self.assertEqual(os.listdir(self.agent.work_dir), [])

    def test_cancel_returns_a_cancelled_status(self):
        self.connect()
        self.farm.part_bytes = 512
        cancel = threading.Event()
        self.farm.on_part = lambda number: number >= 3 and cancel.set()
        status, _ = self.send(cancel=cancel.is_set)
        self.assertEqual(status, plugin.ERR_CANCELED)
        self.assertEqual(os.listdir(self.agent.work_dir), [])
        self.assertEqual(self.notifications(), [])

    def test_strings_follow_orcaslicer_not_the_farm(self):
        self.farm.language = "en"
        orca.host.app_language = "uk_UA"
        self.connect()
        self.send()
        self.assertEqual(self.notifications(), ["Чекає на фермі: Cat wand.gcode"])

    def test_tells_once_per_run_of_a_newer_plugin(self):
        self.farm.plugin_version = "9.1.0"
        self.connect()
        self.record.connected.clear()
        self.connect()
        [notice] = orca.host.ui.notifications
        self.assertEqual(
            notice["text"],
            "The farm has a newer Plastic Barrel plugin (9.1.0). Download it from the slicer address dialog.",
        )
        self.assertEqual(notice["hyper_text"], "Open the farm")

    def test_an_equal_or_older_plugin_is_not_mentioned(self):
        for version in (plugin.VERSION, "0.9.0", None):
            self.farm.plugin_version = version
            self.record.connected.clear()
            self.connect()
        self.assertEqual(self.notifications(), [])

    def test_an_older_farm_gets_plain_gcode_and_one_notice_per_run(self):
        self.farm.info_status = 404
        self.connect()
        self.assertEqual(self.record.calls["local_connect"][0][0], 0)
        self.send()
        self.send()
        self.assertEqual(len(self.farm.plain_uploads), 2)
        self.assertEqual(self.farm.sessions, {})
        self.assertEqual(
            self.notifications(),
            ["This farm is older than the plugin: files go uncompressed and in one request."],
        )

    def test_an_english_slicer_hears_english_from_a_ukrainian_farm(self):
        self.farm.language = "uk"
        self.connect()
        self.send()
        self.assertEqual(self.notifications(), ["Waiting on the farm: Cat wand.gcode"])


def plugin_segment():
    from support import SEGMENT

    return SEGMENT


if __name__ == "__main__":
    unittest.main()
