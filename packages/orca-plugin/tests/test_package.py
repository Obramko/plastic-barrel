"""The plugin file itself: its header, its strings, its imports."""

import ast
import re
import string
import tomllib
import unittest

from support import plugin


def header() -> dict:
    """The PEP 723 header, read as OrcaSlicer reads it."""
    source = open(plugin.__file__, encoding="utf-8").read()
    match = re.search(r"(?m)^# /// script\n((?:#.*\n)*?)# ///$", source)
    assert match is not None, "the plugin has no PEP 723 header"
    lines = [line[2:] if line.startswith("# ") else line[1:] for line in match.group(1).splitlines()]
    return tomllib.loads("\n".join(lines))


class PackageTest(unittest.TestCase):
    def test_the_header_names_the_plugin_its_version_and_type(self):
        meta = header()["tool"]["orcaslicer"]["plugin"]
        self.assertEqual(meta["name"], "plastic-barrel")
        self.assertEqual(meta["type"], "printer-connection")
        self.assertEqual(meta["version"], plugin.VERSION)
        self.assertRegex(meta["version"], r"^\d+\.\d+\.\d+$")
        self.assertEqual(header()["requires-python"], ">=3.12")
        self.assertIn("checked-with-orcaslicer", header()["tool"]["plastic-barrel"])

    def test_every_string_has_english_and_ukrainian_with_the_same_fields(self):
        english, ukrainian = plugin.STRINGS["en"], plugin.STRINGS["uk"]
        self.assertEqual(set(english), set(ukrainian))
        fields = lambda s: {f for _, f, _, _ in string.Formatter().parse(s) if f}  # noqa: E731
        for key in english:
            self.assertEqual(fields(english[key]), fields(ukrainian[key]), key)
            self.assertTrue(ukrainian[key].strip(), key)

    def test_only_the_standard_library_and_orca_are_imported(self):
        tree = ast.parse(open(plugin.__file__, encoding="utf-8").read())
        imported = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module.split(".")[0])
        import sys

        outside = {name for name in imported - {"orca"} if name not in sys.stdlib_module_names}
        self.assertEqual(outside, set())


if __name__ == "__main__":
    unittest.main()
