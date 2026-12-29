"""The parts of `orca.printer_agent` the plugin uses."""

import json
import re
from dataclasses import dataclass

import orca


class PrinterAgentBase:
    """The capability base: its stored config as OrcaSlicer's Config tab keeps it, unless the printer
    profile has one of its own. OrcaSlicer finds that one by the capability's exact name."""

    def __init__(self):
        self._config = "{}"

    def get_config(self):
        values = {} if orca.host.bundle is None else orca.host.bundle.values
        overrides = values.get("printer_plugin_config_overrides", "")
        for entry in json.loads(re.sub(r"\\(.)", r"\1", overrides) or "[]"):
            if (entry["plugin_key"], entry["capability"]) == ("plastic_barrel_orca", self.get_name()):
                return json.dumps(entry["cap_config"])
        return self._config

    def save_config(self, config):
        self._config = config
        return True


@dataclass
class AgentInfo:
    id: str = ""
    name: str = ""
    version: str = ""
    description: str = ""


@dataclass
class PrinterConnectionParams:
    dev_id: str = ""
    host: str = ""
    port: str = ""
    username: str = ""
    password: str = ""
    use_ssl: bool = False
    ca_file: str = ""


@dataclass
class PrintParams:
    dev_id: str = ""
    filename: str = ""
    project_name: str = ""
    plate_index: int = 0
    password: str = ""
    connection_type: str = "lan"


@dataclass
class DetectResult:
    dev_id: str = ""
    dev_name: str = ""
    connect_type: str = ""
    bind_state: str = ""
