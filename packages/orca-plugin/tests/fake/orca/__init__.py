"""A stand-in for OrcaSlicer's embedded `orca` module: enough of it to import the plugin and drive
its printer agent outside OrcaSlicer. Names and signatures follow OrcaSlicer 2.5's plugin API."""

from types import SimpleNamespace

from . import printer_agent

plugins: list = []
capabilities: list = []
permission_requests: list = []


def plugin(cls):
    plugins.append(cls)
    return cls


class base:
    def register_capabilities(self):
        raise NotImplementedError


def register_capability(cls):
    capabilities.append(cls)


def request_permissions(**kwargs):
    permission_requests.append(kwargs)


class _NotificationLevel:
    RegularNotificationLevel = "regular"
    ImportantNotificationLevel = "important"
    WarningNotificationLevel = "warning"
    ErrorNotificationLevel = "error"


class _Ui:
    NotificationLevel = _NotificationLevel

    def __init__(self):
        self.notifications: list[dict] = []

    def push_notification(self, level, text, hyper_text="", on_click=None):
        self.notifications.append(
            {"level": level, "text": text, "hyper_text": hyper_text, "on_click": on_click}
        )


class _Host:
    def __init__(self):
        self.ui = _Ui()
        self.bundle = None

    def preset_bundle(self):
        if self.bundle is None:
            raise RuntimeError("no GUI")
        return self.bundle


host = _Host()


def reset():
    """Forgets what a test left: notifications and the preset bundle."""
    host.ui.notifications.clear()
    host.bundle = None


class FakeBundle:
    """A preset bundle whose full configuration holds `values`."""

    def __init__(self, values: dict):
        self.values = values

    def full_config_value(self, key):
        return self.values.get(key)

    def current_printer_preset(self):
        return SimpleNamespace(config_value=lambda key: self.values.get(key))
