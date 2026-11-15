"""The parts of `orca.printer_agent` the plugin uses."""

from dataclasses import dataclass


class PrinterAgentBase:
    def __init__(self):
        pass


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
