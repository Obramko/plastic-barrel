"""A stand-in for OrcaSlicer's embedded `orca` module: enough of it to import the plugin and drive
its printer agent outside OrcaSlicer. Names and signatures follow OrcaSlicer 2.5's plugin API."""

import threading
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


class LifecycleEvent:
    """The application moments a capability hears about (a few of OrcaSlicer's)."""

    ProjectOpened = "ProjectOpened"
    PresetSelected = "PresetSelected"
    PresetSaved = "PresetSaved"


class _NotificationLevel:
    RegularNotificationLevel = "regular"
    ImportantNotificationLevel = "important"
    WarningNotificationLevel = "warning"
    ErrorNotificationLevel = "error"


class _Window:
    """What `create_window` answers: a handle the plugin may close."""

    def __init__(self, ui, on_close):
        self._ui = ui
        self._on_close = on_close
        self.open = True

    def close(self):
        if self.open:
            self.open = False
            self._ui.closed_windows += 1
            if self._on_close is not None:
                self._on_close()

    def is_open(self):
        return self.open


class _Ui:
    NotificationLevel = _NotificationLevel
    WINDOW_MODELESS = 0
    WINDOW_MODAL = 1

    def __init__(self):
        self.notifications: list[dict] = []
        self.windows: list[dict] = []
        self.closed_windows = 0
        # What the person does in the next window: a dict submits it, None closes it (Escape), and
        # "wait" leaves it open until the plugin closes it.
        self.answer: object = None

    def create_window(
        self,
        html,
        title="OrcaSlicer",
        width=820,
        height=600,
        on_message=None,
        on_close=None,
        style=0,
        on_submit=None,
    ):
        """Returns at once, as OrcaSlicer's does; the person answers on another thread."""
        window = _Window(self, on_close)
        self.windows.append({"html": html, "title": title, "style": style})
        answer = self.answer

        def answer_it():
            if answer == "wait":
                return
            if answer is None:
                window.close()
            elif window.open:
                window.open = False
                on_submit(answer)

        threading.Timer(0.05, answer_it).start()
        return window

    def push_notification(self, level, text, hyper_text="", on_click=None):
        self.notifications.append(
            {"level": level, "text": text, "hyper_text": hyper_text, "on_click": on_click}
        )


class _Plater:
    """The 3D view's project: `export_3mf_copy` writes a small 3MF, or fails as told;
    `project_path` is `path`, empty for a project never saved and an error for None."""

    def __init__(self):
        self.path: str | None = ""
        self.fail: str | None = None
        self.hang = False
        self.exports: list[dict] = []

    def project_path(self):
        if self.path is None:
            raise RuntimeError("no 3D view")
        return self.path

    def export_3mf_copy(self, path):
        self.exports.append({"path": path, "thread": threading.current_thread().name})
        if self.hang:
            threading.Event().wait(5)
        if self.fail is not None:
            raise RuntimeError(self.fail)
        import zipfile

        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr("3D/3dmodel.model", "<model/>")
            archive.writestr("Metadata/model_settings.config", "<config/>")


class _Host:
    def __init__(self):
        self.ui = _Ui()
        self.bundle = None
        self.the_plater = _Plater()
        self.app_language = "en_US"

    def app_info(self):
        return {"version": "2.5.1", "language": self.app_language}

    def plater(self):
        return self.the_plater

    def preset_bundle(self):
        if self.bundle is None:
            raise RuntimeError("no GUI")
        return self.bundle


host = _Host()


def reset():
    """Forgets what a test left: notifications and the preset bundle."""
    host.ui.notifications.clear()
    host.ui.windows.clear()
    host.ui.closed_windows = 0
    host.ui.answer = None
    host.bundle = None
    host.the_plater = _Plater()
    host.app_language = "en_US"


class FakeBundle:
    """A preset bundle whose full configuration holds `values`."""

    def __init__(self, values: dict):
        self.values = values

    def full_config_value(self, key):
        return self.values.get(key)

    def current_printer_preset(self):
        return SimpleNamespace(config_value=lambda key: self.values.get(key))
