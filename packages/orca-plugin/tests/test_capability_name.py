"""The name OrcaSlicer files the agent's settings under. It looks them up by the capability's exact
name, so a renamed capability loses the farm address of every printer profile. Plugins 1.4.1 and
1.4.2 were renamed so; what was saved with them is found as well."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest

from support import KEY, orca, plugin
from test_print_once import DRIVER, happy_dom

OLD_TOWER = "https://farm.example/slicer/OldTower"
NEW_TOWER = "https://farm.example/slicer/NewTower"
# What OrcaSlicer itself stores for every profile when it loads the plugin and finds no settings under
# the capability's name (`get_default_config`): no choice of a person's.
UNTOUCHED = plugin.PlasticBarrelAgent().get_default_config()
FIRST_NAME = "plastic-barrel"
LATER_NAME = "Plastic Barrel"


def entry(capability, address=None, plugin_key="plastic_barrel_orca", **config):
    """The settings of one capability, as OrcaSlicer stores them."""
    if address is not None:
        config = {"address": address, "apiKey": KEY, **config}
    return {
        "cap_config": config,
        "capability": capability,
        "capability_type": "printer-connection",
        "plugin_key": plugin_key,
        "plugin_version": "1.4.2",
    }


class CapabilityNameTest(unittest.TestCase):
    def setUp(self):
        orca.reset()
        self.agent = plugin.PlasticBarrelAgent()
        self.addCleanup(self.agent.on_unload)
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.agent.config_file = os.path.join(folder.name, "config.json")

    def profile(self, *entries, **values):
        """A printer profile with these plugin settings; a preset's text comes escaped, as
        OrcaSlicer writes it into a file."""
        text = json.dumps(entries, ensure_ascii=False) if entries else ""
        escaped = text.replace("\\", "\\\\").replace('"', '\\"')
        orca.host.bundle = orca.FakeBundle({"printer_plugin_config_overrides": escaped, **values})

    def every_profile(self, *entries):
        """Settings saved in OrcaSlicer's Plugins window, which every profile falls back to."""
        with open(self.agent.config_file, "w", encoding="utf-8") as file:
            json.dump({"config": entries}, file)

    def address(self):
        address, problem = self.agent.resolve()
        self.assertIsNone(problem)
        self.assertEqual(address.key, KEY)
        return address.base

    def test_the_name_is_the_first_one_whatever_the_product_is_called(self):
        """Do not change it: OrcaSlicer finds the settings of every printer profile by it, and throws
        away those whose name is not the agent's ID when the profile's agent changes."""
        self.assertEqual(self.agent.get_name(), "plastic-barrel")
        self.assertEqual(self.agent.get_agent_info().id, "plastic-barrel")

    def test_a_person_reads_the_products_name(self):
        self.assertEqual(self.agent.get_agent_info().name, "Plastic Barrel")

    def test_settings_under_the_first_name_are_found(self):
        self.profile(entry(FIRST_NAME, OLD_TOWER), print_host="192.0.2.7")
        self.assertEqual(self.address(), OLD_TOWER)

    def test_settings_under_the_later_name_are_found(self):
        self.profile(entry(LATER_NAME, NEW_TOWER, note='a "cat"\\tower'), print_host="192.0.2.7")
        self.assertEqual(self.address(), NEW_TOWER)

    def test_the_first_name_wins_over_the_later_one(self):
        self.profile(entry(LATER_NAME, NEW_TOWER), entry(FIRST_NAME, OLD_TOWER))
        self.every_profile(entry(LATER_NAME, NEW_TOWER))
        self.assertEqual(self.address(), OLD_TOWER)

    def test_settings_for_every_profile_under_the_later_name_are_found(self):
        self.profile(print_host="192.0.2.7")
        self.every_profile(
            entry(FIRST_NAME, send_project_with_each_plate=True),
            entry(LATER_NAME, NEW_TOWER, send_project_with_each_plate=False),
        )
        self.agent.save_config(json.dumps({"send_project_with_each_plate": True}))
        self.assertEqual(self.address(), NEW_TOWER)
        self.assertFalse(self.agent.send_project_enabled())

    def test_the_defaults_orcaslicer_stored_at_loading_do_not_hide_the_later_name(self):
        self.agent.save_config(json.dumps(UNTOUCHED))
        self.profile(print_host="192.0.2.7")
        self.every_profile(entry(FIRST_NAME, **UNTOUCHED), entry(LATER_NAME, NEW_TOWER))
        self.assertEqual(self.address(), NEW_TOWER)

    def test_the_defaults_under_the_later_name_do_not_count(self):
        self.agent.save_config(json.dumps({**UNTOUCHED, "send_project_with_each_plate": False}))
        self.profile(print_host=OLD_TOWER, printhost_apikey=KEY)
        self.every_profile(entry(LATER_NAME, **UNTOUCHED))
        self.assertEqual(self.address(), OLD_TOWER)
        self.assertFalse(self.agent.send_project_enabled())

    def test_the_defaults_in_a_profile_do_not_hide_the_settings_for_every_profile(self):
        self.profile(entry(LATER_NAME, **UNTOUCHED))
        self.every_profile(entry(LATER_NAME, NEW_TOWER))
        self.assertEqual(self.address(), NEW_TOWER)

    def test_a_profiles_own_settings_win_over_those_for_every_profile(self):
        self.profile(entry(LATER_NAME, OLD_TOWER))
        self.every_profile(entry(LATER_NAME, NEW_TOWER))
        self.assertEqual(self.address(), OLD_TOWER)

    def test_another_plugins_settings_are_left_alone(self):
        other = entry(LATER_NAME, NEW_TOWER, plugin_key="laser_mouse")
        self.profile(other)
        self.every_profile(other)
        self.assertEqual(self.agent.resolve(), (None, "no_address"))

    def test_settings_that_cannot_be_read_count_as_none(self):
        for text in ("not json", "{}", "[1, {}]", '{"config": 3}', '{"config": [null]}'):
            with self.subTest(text=text):
                orca.host.bundle = None
                with open(self.agent.config_file, "w", encoding="utf-8") as file:
                    file.write(text)
                self.agent.later_settings = None
                self.assertEqual(self.agent.resolve(), (None, "no_address"))

    def test_without_settings_the_profiles_farm_host_is_used(self):
        self.profile(print_host=OLD_TOWER, printhost_apikey=KEY)
        self.assertEqual(self.address(), OLD_TOWER)

    def test_without_settings_a_printers_own_host_says_where_to_paste_the_address(self):
        self.profile(print_host="192.0.2.7")
        address, problem = self.agent.resolve()
        self.assertIsNone(address)
        message = plugin.text("en", problem)
        self.assertIn("no farm address", message)
        self.assertIn("Configure…", message)
        self.assertIn("Configure…", plugin.text("uk", problem))
        self.assertEqual(plugin.text("en", f"device_{problem}"), "Plastic Barrel: farm address not set")

    def test_a_wrong_address_in_the_settings_is_still_called_wrong(self):
        self.profile(entry(FIRST_NAME, "https://farm.example/"))
        self.assertEqual(self.agent.resolve(), (None, "not_a_farm_address"))


@unittest.skipIf(shutil.which("node") is None or happy_dom() is None, "needs node and happy-dom")
class SettingsFormTest(unittest.TestCase):
    """The settings form shows what the plugin uses, so saving it keeps the address."""

    def setUp(self):
        orca.reset()
        self.agent = plugin.PlasticBarrelAgent()
        self.agent.config_file = os.path.join(tempfile.gettempdir(), "no-such-folder", "config.json")

    def saved(self, stored):
        """What the form saves when a person presses Save at once."""
        done = subprocess.run(
            ["node", DRIVER, happy_dom()],
            input=json.dumps({"html": self.agent.get_config_ui(), "steps": [["submit"]], "config": stored}),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)["answer"]

    def test_settings_under_the_later_name_are_filled_in(self):
        later = entry(LATER_NAME, NEW_TOWER, send_project_with_each_plate=False)
        orca.host.bundle = orca.FakeBundle(
            {"printer_plugin_config_overrides": json.dumps([later]).replace('"', '\\"')}
        )
        for stored in ({}, UNTOUCHED):
            with self.subTest(stored=stored):
                self.assertEqual(self.saved(stored), later["cap_config"])

    def test_the_forms_own_settings_are_kept(self):
        stored = {"address": OLD_TOWER, "apiKey": KEY, "send_project_with_each_plate": True}
        self.assertEqual(self.saved(stored), stored)


if __name__ == "__main__":
    unittest.main()
