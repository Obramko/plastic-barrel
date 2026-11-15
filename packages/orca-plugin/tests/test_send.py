"""Sending a plate: the gcode out of the `.gcode.3mf`, gzip, parts, the finish and its failures."""

import gzip
import os
import tempfile
import unittest

from support import CLIPS_GCODE, HANDLE_GCODE, KEY, FakeFarm, gcode_3mf, plugin


class SendTest(unittest.TestCase):
    def setUp(self):
        self.farm = FakeFarm(part_bytes=4096)
        self.addCleanup(self.farm.close)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = folder.name
        self.work_dir = os.path.join(self.dir, "outgoing")
        self.source = gcode_3mf(
            os.path.join(self.dir, "Cat wand.gcode.3mf"), {1: CLIPS_GCODE, 2: HANDLE_GCODE}
        )
        address = plugin.address_from(self.farm.print_host, "", False, KEY)
        self.client = plugin.Farm(address, timeout=5)
        self.sleeps = []
        self.sender = plugin.Sender(
            self.client, self.work_dir, sleep=self.sleeps.append, poll_seconds=0
        )
        self.progress = []
        self.info = self.client.info()

    def send(self, plate=2, cancelled=lambda: False, info="farm"):
        return self.sender.send(
            self.source,
            plate,
            "Cat wand.gcode",
            False,
            self.info if info == "farm" else info,
            lambda message, percent: self.progress.append((message, percent)),
            cancelled,
        )

    def leftovers(self):
        return os.listdir(self.work_dir) if os.path.isdir(self.work_dir) else []

    def test_sends_the_plate_gzipped_in_parts_and_reads_the_result(self):
        result = self.send()
        self.assertEqual(result["kind"], "waiting")
        [session] = self.farm.sessions.values()
        self.assertEqual(session["encoding"], "gzip")
        self.assertEqual(session["plainSizeBytes"], len(HANDLE_GCODE))
        self.assertEqual(session["sizeBytes"], len(session["bytes"]))
        self.assertEqual(gzip.decompress(session["bytes"]), HANDLE_GCODE)
        self.assertLess(session["sizeBytes"], len(HANDLE_GCODE) // 3)
        patches = [r for r in self.farm.requests if r[0] == "PATCH"]
        self.assertEqual(len(patches), -(-session["sizeBytes"] // 4096))
        self.assertGreater(len(patches), 1)
        messages = [m for m, _ in self.progress]
        self.assertEqual(messages[0], "Compressing")
        self.assertIn("Sending to the farm 0 %", messages)
        self.assertIn("Sending to the farm 100 %", messages)
        self.assertEqual(messages[-1], "Reading the file on the farm")
        shares = [p for m, p in self.progress if m.startswith("Sending")]
        self.assertEqual(shares, sorted(shares))
        self.assertEqual(self.leftovers(), [])

    def test_takes_the_only_plate_whatever_its_number(self):
        gcode_3mf(self.source, {3: CLIPS_GCODE})
        self.send(plate=1)
        [session] = self.farm.sessions.values()
        self.assertEqual(gzip.decompress(session["bytes"]), CLIPS_GCODE)

    def test_a_missing_plate_among_several_fails_and_sends_nothing(self):
        with self.assertRaises(plugin.FarmError) as raised:
            self.send(plate=5)
        self.assertIn("plate 5", raised.exception.message)
        self.assertEqual(self.farm.sessions, {})

    def test_a_dropped_part_resumes_from_the_offset_the_farm_reports(self):
        self.farm.drop_parts = {2}
        self.send()
        [session] = self.farm.sessions.values()
        self.assertEqual(gzip.decompress(session["bytes"]), HANDLE_GCODE)
        self.assertEqual([s for s in self.sleeps if s], [1])

    def test_gives_up_after_ten_failures_in_a_row(self):
        self.farm.drop_parts = set(range(2, 100))
        with self.assertRaises(plugin.FarmError) as raised:
            self.send()
        self.assertIn("stopped answering", raised.exception.message)
        self.assertEqual(self.sleeps, [1, 2, 4, 8, 15, 15, 15, 15, 15, 15])
        self.assertEqual(self.leftovers(), [])

    def test_cancel_stops_between_parts(self):
        stop = {"now": False}
        self.farm.on_part = lambda number: stop.update(now=number >= 2)
        with self.assertRaises(plugin.Cancelled):
            self.send(cancelled=lambda: stop["now"])
        self.assertEqual(self.farm.parts_seen, 2)
        self.assertFalse(any(path.endswith("/finish") for _, path in self.farm.requests))
        self.assertEqual(self.leftovers(), [])

    def test_a_refusal_at_the_opening_ends_the_send_with_the_farm_message(self):
        self.farm.open_error = (
            413,
            {"error": "The file is larger than this farm takes (400 MiB)", "code": "file_too_large"},
        )
        with self.assertRaises(plugin.FarmError) as raised:
            self.send()
        self.assertEqual(raised.exception.status, 413)
        self.assertEqual(raised.exception.message, "The file is larger than this farm takes (400 MiB)")
        self.assertEqual(self.leftovers(), [])

    def test_a_failed_finish_ends_the_send_with_the_farm_message(self):
        self.farm.fail_finish = {"status": 415, "code": "three_mf", "message": "This is a 3MF project"}
        with self.assertRaises(plugin.FarmError) as raised:
            self.send()
        self.assertEqual((raised.exception.status, raised.exception.code), (415, "three_mf"))
        self.assertEqual(raised.exception.message, "This is a 3MF project")

    def test_without_farm_info_sends_plain_gcode_in_one_request(self):
        result = self.send(info=None)
        self.assertEqual(result, {"kind": "plain"})
        self.assertEqual(self.farm.sessions, {})
        [upload] = self.farm.plain_uploads
        self.assertTrue(upload["contentType"].startswith("multipart/form-data; boundary="))
        self.assertIn(b'filename="Cat wand.gcode"', upload["body"])
        self.assertIn(HANDLE_GCODE, upload["body"])
        self.assertIn(b'name="print"\r\n\r\nfalse', upload["body"])
        self.assertEqual(self.leftovers(), [])


class NamesAndAddressesTest(unittest.TestCase):
    def test_the_file_is_named_after_the_job(self):
        self.assertEqual(plugin.file_name("Cat wand.gcode.3mf", "/tmp/x"), "Cat wand.gcode")
        self.assertEqual(plugin.file_name("Cat wand", "/tmp/x"), "Cat wand.gcode")
        self.assertEqual(plugin.file_name("", "/tmp/.42.1.gcode.3mf"), "42.1.gcode")
        self.assertEqual(plugin.file_name("a/b#c", ""), "a_b_c.gcode")

    def test_a_slicer_address_from_the_printer_host(self):
        address = plugin.address_from("https://farm.example/slicer/Xy3/", "", False, "k")
        self.assertEqual(address.base, "https://farm.example/slicer/Xy3")
        self.assertEqual(address.url("farm/info"), "https://farm.example/slicer/Xy3/farm/info")
        self.assertEqual(address.farm, "https://farm.example/")
        self.assertEqual(
            plugin.address_from("farm.local/slicer/Xy3", "8080", False, "k").base,
            "http://farm.local:8080/slicer/Xy3",
        )
        self.assertEqual(
            plugin.address_from("farm.local:7125/slicer/Xy3", "", True, "k").base,
            "https://farm.local:7125/slicer/Xy3",
        )

    def test_a_host_without_a_slicer_path_is_not_a_farm(self):
        self.assertIsNone(plugin.address_from("192.168.1.20:7125", "", False, "k"))
        self.assertIsNone(plugin.address_from("farm.example/slicer", "", False, "k"))
        self.assertIsNone(plugin.address_from("", "", False, "k"))


if __name__ == "__main__":
    unittest.main()
