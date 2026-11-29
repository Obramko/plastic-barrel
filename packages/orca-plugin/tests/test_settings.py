"""Where the agent finds the farm: its own settings in the printer profile first, the physical
printer's host and key after them, and a device that says what is missing when neither works."""

import json
import sys
import threading
import unittest

from support import KEY, FakeFarm, orca, plugin

pa = orca.printer_agent


class Recorder:
    def __init__(self):
        self.calls = {}
        self.event = threading.Event()

    def fn(self, key):
        def call(*args):
            self.calls.setdefault(key, []).append(args)
            self.event.set()

        return call


class SettingsTest(unittest.TestCase):
    def setUp(self):
        orca.reset()
        self.farm = FakeFarm()
        self.addCleanup(self.farm.close)
        self.agent = plugin.PlasticBarrelAgent()
        self.addCleanup(self.agent.on_unload)
        self.record = Recorder()
        self.agent.set_on_ssdp_msg_fn(self.record.fn("ssdp"))
        self.agent.set_on_local_connect_fn(self.record.fn("local_connect"))
        self.agent.set_on_local_message_fn(self.record.fn("local_message"))
        self.agent.set_queue_on_main_fn(lambda task: task())

    def configure(self, **config):
        self.agent.save_config(json.dumps(config))

    def devices(self, count):
        """The devices announced so far, waiting until there are `count` of them."""
        for _ in range(100):
            found = [json.loads(args[0]) for args in self.record.calls.get("ssdp", [])]
            if len(found) >= count:
                return found
            self.record.event.wait(0.05)
            self.record.event.clear()
        self.fail(f"expected {count} announcements, got {self.record.calls.get('ssdp')}")

    def connect(self, dev_id, password=plugin.PLACEHOLDER_CODE):
        self.record.calls.pop("local_connect", None)
        params = pa.PrinterConnectionParams(dev_id=dev_id, host="127.0.0.1", password=password)
        self.assertEqual(self.agent.connect_printer(params), 0)
        for _ in range(100):
            if self.record.calls.get("local_connect"):
                return self.record.calls["local_connect"]
            self.record.event.wait(0.05)
            self.record.event.clear()
        self.fail("the agent never answered the connection")

    def test_the_default_config_shows_what_to_fill_in(self):
        self.assertEqual(
            self.agent.get_default_config(),
            {"address": "", "apiKey": "", plugin.SEND_PROJECT: True},
        )

    def test_without_an_address_a_device_says_so_and_does_not_connect(self):
        self.agent.start_discovery(True, False)
        [device] = self.devices(1)
        self.assertEqual(device["dev_id"], plugin.SETUP_DEVICE)
        self.assertEqual(device["dev_name"], "Plastic Barrel: farm address not set")
        [(status, dev_id, message)] = self.connect(plugin.SETUP_DEVICE)
        self.assertEqual((status, dev_id), (1, plugin.SETUP_DEVICE))
        self.assertIn("Plastic Barrel settings of the printer profile", message)
        self.assertEqual(self.farm.requests, [])

    def test_the_address_and_key_in_the_settings_find_the_farm(self):
        self.configure(address=self.farm.print_host, apiKey=KEY)
        self.agent.start_discovery(True, False)
        first, checked = self.devices(2)
        # The id OrcaSlicer itself gives the farm's host, so a device it already knows (with its
        # access code) is taken over instead of a new, locked one.
        self.assertEqual(first["dev_id"], f"127.0.0.1:{self.farm.port}")
        self.assertEqual(checked["dev_id"], first["dev_id"])
        self.assertEqual(checked["dev_name"], "Cat Tower 0.4 on the farm")
        # OrcaSlicer stores 88888888 as the access code of a printer confirmed with an empty one.
        # The fake farm refuses any other key, so connecting proves the settings' key went out.
        [(status, _, message)] = self.connect(checked["dev_id"])
        self.assertEqual((status, message), (0, ""))

    def test_the_settings_win_over_the_physical_printer(self):
        orca.host.bundle = orca.FakeBundle(
            {"print_host": "http://127.0.0.1:9/slicer/OldTower", "printhost_port": "", "printhost_apikey": "old"}
        )
        self.configure(address=self.farm.print_host, apiKey=KEY)
        [(status, _, _)] = self.connect("anything")
        self.assertEqual(status, 0)

    def test_the_physical_printer_is_used_when_the_settings_are_empty(self):
        orca.host.bundle = orca.FakeBundle(
            {"print_host": self.farm.print_host, "printhost_port": "", "printhost_apikey": KEY}
        )
        self.configure(address="", apiKey="")
        self.agent.start_discovery(True, False)
        _, checked = self.devices(2)
        self.assertEqual(checked["dev_name"], "Cat Tower 0.4 on the farm")

    def test_an_address_without_a_key_says_so(self):
        self.configure(address=self.farm.print_host)
        self.agent.start_discovery(True, False)
        [device] = self.devices(1)
        self.assertEqual(device["dev_name"], "Plastic Barrel: farm key not set")

    def test_a_wrong_key_names_the_device_after_the_refusal(self):
        self.configure(address=self.farm.print_host, apiKey="not-the-key")
        self.agent.start_discovery(True, False)
        _, checked = self.devices(2)
        self.assertEqual(checked["dev_name"], "Plastic Barrel: the farm refused the key")
        [(status, _, message)] = self.connect(checked["dev_id"])
        self.assertEqual(status, 1)
        self.assertIn("refused the address or the key", message)

    def test_a_changed_profile_announces_its_own_farm_address(self):
        self.agent.start_discovery(True, False)
        self.devices(1)
        self.configure(address=self.farm.print_host, apiKey=KEY)
        self.agent.on_lifecycle_event(orca.LifecycleEvent.PresetSelected, None)
        devices = self.devices(3)
        self.assertEqual(devices[-1]["dev_name"], "Cat Tower 0.4 on the farm")

    def test_an_unchanged_profile_is_not_announced_again(self):
        self.configure(address=self.farm.print_host, apiKey=KEY)
        self.agent.start_discovery(True, False)
        self.devices(2)
        self.agent.on_lifecycle_event(orca.LifecycleEvent.PresetSelected, None)
        self.agent.on_lifecycle_event(orca.LifecycleEvent.ProjectOpened, None)
        self.assertEqual(len(self.record.calls["ssdp"]), 2)

    def test_before_the_farm_answers_the_words_follow_orcaslicer(self):
        orca.host.app_language = "uk_UA"
        self.agent.start_discovery(True, False)
        [device] = self.devices(1)
        self.assertEqual(device["dev_name"], "Plastic Barrel: адресу ферми не задано")
        self.assertIn("Адреса для слайсера", self.agent.get_config_ui())

    def test_requests_name_the_host_so_one_grant_covers_every_route(self):
        """OrcaSlicer keeps a network grant for the exact URL of a urllib request, but for the host
        of an http.client connection."""
        seen = []
        recording = threading.Event()
        recording.set()

        def hook(event, args):
            if recording.is_set() and event in ("urllib.Request", "http.client.connect"):
                seen.append((event, args[1] if event == "http.client.connect" else args[0]))

        sys.addaudithook(hook)
        address = plugin.address_from(self.farm.print_host, "", False, KEY)
        plugin.Farm(address).info()
        recording.clear()
        self.assertEqual(seen, [("http.client.connect", "127.0.0.1")])

    def test_a_changed_profile_moves_the_connected_device_to_its_settings(self):
        self.configure(address=self.farm.print_host, apiKey=KEY)
        self.agent.start_discovery(True, False)
        _, checked = self.devices(2)
        [(status, _, _)] = self.connect(checked["dev_id"])
        self.assertEqual(status, 0)
        self.configure(address=self.farm.print_host, apiKey="not-the-key")
        self.agent.on_lifecycle_event(orca.LifecycleEvent.PresetSelected, None)
        self.assertEqual(self.agent.address.key, "not-the-key")

    def test_the_form_says_how_the_last_check_went(self):
        self.configure(address=self.farm.print_host, apiKey="not-the-key")
        self.agent.start_discovery(True, False)
        self.devices(2)
        self.assertIn("the farm refused the key", self.agent.get_config_ui())

    def test_the_device_answers_what_the_send_window_asks_before_it_lets_a_file_go(self):
        self.configure(address=self.farm.print_host, apiKey=KEY)
        [(status, dev_id, _)] = self.connect(f"127.0.0.1:{self.farm.port}")
        self.assertEqual(status, 0)
        self.record.calls.pop("local_message", None)
        version = json.dumps({"info": {"command": "get_version", "sequence_id": "20003"}})
        push_all = json.dumps({"pushing": {"command": "pushall", "push_target": 1, "sequence_id": "20004"}})
        self.assertEqual(self.agent.send_message(dev_id, version, 0, 0), 0)
        self.assertEqual(self.agent.send_message_to_printer(dev_id, push_all, 0, 0), 0)
        answers = [json.loads(args[1]) for args in self.record.calls["local_message"]]
        [info] = [a["info"] for a in answers if "info" in a]
        self.assertEqual((info["command"], info["result"]), ("get_version", "success"))
        self.assertEqual(info["module"][0]["name"], "ota")
        [push] = [a["print"] for a in answers if "print" in a]
        self.assertEqual((push["command"], push["msg"]), ("push_status", 0))
        self.assertIn("sequence_id", push)

    def test_the_device_names_no_model_so_send_is_not_blocked_on_one(self):
        self.configure(address=self.farm.print_host, apiKey=KEY)
        self.agent.start_discovery(True, False)
        for device in self.devices(2):
            self.assertEqual(device["dev_type"], "")

    def test_the_settings_have_their_own_form(self):
        self.assertTrue(self.agent.has_config_ui())
        page = self.agent.get_config_ui()
        for part in ('id="address"', 'id="apiKey"', 'id="send-project"', "window.orca.saveConfig", "window.orca.onConfig"):
            self.assertIn(part, page)


if __name__ == "__main__":
    unittest.main()
