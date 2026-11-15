"""The parts of `orca.printer_agent` the plugin uses."""

from dataclasses import dataclass


class PrinterAgentBase:
    """The capability base: its stored config as OrcaSlicer's Config tab keeps it."""

    def __init__(self):
        self._config = "{}"

    def get_config(self):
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
