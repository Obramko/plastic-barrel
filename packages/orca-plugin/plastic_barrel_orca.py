# /// script
# requires-python = ">=3.12"
#
# [tool.orcaslicer.plugin]
# name = "plastic-barrel"
# description = "Sends sliced plates to a Plastic Barrel farm through your slicer address, compressed and in parts."
# author = "Plastic Barrel contributors"
# version = "1.4.3"
# type = "printer-connection"
#
# [tool.plastic-barrel]
# license = "AGPL-3.0-only"
# checked-with-orcaslicer = "2.5.1"
# ///
"""A printer agent for OrcaSlicer 2.5 that sends a plate's gcode to a Plastic Barrel farm.

The printer profile keeps the address and key of the person's slicer address
(``https://farm.example/slicer/<segment>``). Send and Print take the plate's gcode out of the
``.gcode.3mf`` OrcaSlicer hands over, gzip it and send it in parts through an upload session of the
farm, then report what became of it. A farm without these routes gets the plain gcode in one request,
as a slicer without the plugin sends it.

Only Python's standard library is used, so OrcaSlicer installs the file with no network.

Copyright the Plastic Barrel contributors. Licensed under the GNU Affero General Public License,
version 3 only (AGPL-3.0-only).
"""

from __future__ import annotations

import datetime
import gzip
import http.client
import json
import os
import queue
import re
import shutil
import threading
import time
import urllib.parse
import uuid
import webbrowser
import zipfile
import xml.etree.ElementTree as ElementTree
from dataclasses import dataclass
from typing import Callable

import orca

VERSION = "1.4.3"
AGENT_ID = "plastic-barrel"
AGENT_NAME = "Plastic Barrel"
# OrcaSlicer files the agent's settings under the capability's name, finds them by that exact name, and
# drops those whose name is not the agent's ID when a profile's printer agent changes. So it stays the
# ID and never follows the product's name.
CAPABILITY_NAME = AGENT_ID
# What plugins 1.4.1 and 1.4.2 called the capability; settings saved with them are still under it.
LATER_CAPABILITY_NAME = "Plastic Barrel"
# OrcaSlicer's key of a plugin installed from a file: the file's name.
PLUGIN_KEY = os.path.splitext(os.path.basename(__file__))[0]

# Status codes OrcaSlicer understands (bambu_networking.hpp).
SUCCESS = 0
ERR_CONNECT_FAILED = -2
ERR_CANCELED = -18
ERR_UPLOAD_FAILED = -5010
ERR_NOT_SUPPORTED = -7010

# Stages of OrcaSlicer's send and print jobs (SendingPrintJobStage).
STAGE_CREATE = 0
STAGE_UPLOAD = 1
STAGE_ERROR = 7

# Delays between tries after a part fails for the network or the farm (upload sessions design,
# section 5): 1, 2, 4, 8, then every 15 seconds, ten tries in a row at most.
RETRY_DELAYS = (1, 2, 4, 8, 15, 15, 15, 15, 15, 15)
# How often the farm is asked whether it has read a finished file.
POLL_SECONDS = 1.0
# How often the device's state is pushed, so OrcaSlicer keeps it connected (it drops it after 30 s).
STATUS_SECONDS = 5.0
GZIP_LEVEL = 6
# How long the UI thread may take to write the project copy before the send goes on without it.
EXPORT_SECONDS = 60.0
# How long to wait for the UI thread to say where the project is saved, before sending without a name.
PROJECT_PATH_SECONDS = 10.0
# The capability's settings, kept per printer profile: the slicer address and its key, and whether
# the project goes with each plate (on unless turned off).
ADDRESS = "address"
API_KEY = "apiKey"
SEND_PROJECT = "send_project_with_each_plate"
# The access code OrcaSlicer stores for a printer confirmed with an empty one; it is no farm key.
PLACEHOLDER_CODE = "88888888"
# The device announced while the printer profile has no usable farm address.
SETUP_DEVICE = "plastic-barrel-setup"
CHUNK_BYTES = 1024 * 1024

STRINGS: dict[str, dict[str, str]] = {
    "en": {
        "compressing": "Compressing",
        "sending": "Sending to the farm {percent} %",
        "reading": "Reading the file on the farm",
        "waiting": "Waiting on the farm: {name}",
        "version_added": "{plate}: version {number}",
        "version_added_copied": "{plate}: version {number}, maps copied",
        "already": "This is version {number} of {plate} already",
        "open_farm": "Open the farm",
        "newer_plugin": (
            "The farm has a newer Plastic Barrel plugin ({version}). "
            "Download it from the slicer address dialog."
        ),
        "old_farm": "This farm is older than the plugin: files go uncompressed and in one request.",
        "device": "{profile} on the farm",
        "no_farm": "The farm does not answer at {address}: {reason}",
        "wrong_key": (
            "The farm refused the address or the key. "
            "Check them in the Plastic Barrel settings of the printer profile."
        ),
        "not_a_farm_address": (
            "The address in the printer profile is not a farm slicer address. "
            "Copy it from the farm's slicer address dialog."
        ),
        "host_not_a_farm_address": (
            "The plugin has no farm address of its own in this printer profile, and the profile's "
            "printer host is not one. In the profile, press Configure… next to Capabilities and paste "
            "the settings from the farm's slicer address dialog."
        ),
        "no_address": "Paste the farm address and key into the Plastic Barrel settings of the printer profile.",
        "no_key": "The farm key is missing. Paste it into the Plastic Barrel settings of the printer profile.",
        "device_no_address": "Plastic Barrel: farm address not set",
        "device_host_not_a_farm_address": "Plastic Barrel: farm address not set",
        "device_no_key": "Plastic Barrel: farm key not set",
        "device_not_a_farm_address": "Plastic Barrel: not a farm slicer address",
        "device_refused": "Plastic Barrel: the farm refused the key",
        "device_no_farm": "Plastic Barrel: the farm does not answer",
        "settings_intro": (
            "Copy the address and the key from the farm: Printer models, Show the address. "
            "Pasting the whole snippet into either field fills both."
        ),
        "settings_address": "Slicer address",
        "settings_key": "Key",
        "settings_send_project": "Send the project with each plate",
        "settings_bad_address": "The address ends with /slicer/ and a code, as the farm shows it.",
        "settings_save": "Save",
        "settings_saved": (
            "Saved. Close this window and save the printer profile; "
            "the device in the send window then shows how the farm answered."
        ),
        "last_check": "Last check: {result}",
        "no_plate_gcode": "The sliced file has no gcode for plate {plate}.",
        "too_many_failures": "The farm stopped answering while the file was on its way: {reason}",
        "sending_project": "Sending the project {percent} %",
        "project_not_sent": "Sent the file; the project was not sent: {reason}",
        "export_timed_out": "OrcaSlicer did not save a copy of the project within a minute",
        "cancelled": "the send was cancelled",
        "window_title": "Where does {plate} of “{project}” go?",
        "plate_number": "plate {number}",
        "plate_named": "“{name}”",
        "linked": "linked",
        "proposed": "proposed by the farm",
        "another_plate": "Another plate…",
        "which_plate": "Plate",
        "new_plate": "New plate",
        "new_plate_name": "Name of the new plate",
        "decide_on_farm": "Decide on the farm",
        "decide_on_farm_hint": "The file waits under Files that need attention.",
        "new_version": "New version right away",
        "new_version_hint": "When the objects and filaments are those of the newest version.",
        "remember": "Remember for this slicer plate",
        "send": "Send",
        "cancel": "Cancel",
        "version": "version {number}",
        "service_plate": "Service plate, no parts",
        "print_once": "Print once",
        "print_once_hint": "No plate and no parts. The file stays on the farm among one-off files.",
        "pick_on_farm": "Pick on the farm",
        "pick_on_farm_hint": "The file waits among one-off files. A person starts it from there.",
        "print_on": "Print on {printer}",
        "printer_free": "Free",
        "filament_left": "about {left} g left",
        "filament_low": "about {left} g left, the file needs {needed} g",
        "printing_until": "Printing, until {time}",
        "one_off_started": "{name}: starting on {printer}",
        "one_off_power": "{name}: starts on {printer} by itself when power is free",
        "one_off_refused": "{printer}: {reason}. The file waits among one-off files.",
        "one_off_refused_alone": "{reason}. The file waits among one-off files.",
        "one_off_waiting": "{name} waits among one-off files",
    },
    "uk": {
        "compressing": "Стискання",
        "sending": "Надсилання на ферму {percent} %",
        "reading": "Ферма читає файл",
        "waiting": "Чекає на фермі: {name}",
        "version_added": "{plate}: версія {number}",
        "version_added_copied": "{plate}: версія {number}, мапи скопійовано",
        "already": "Це вже версія {number} плити «{plate}»",
        "open_farm": "Відкрити ферму",
        "newer_plugin": (
            "Ферма має новішу версію плагіна Plastic Barrel ({version}). "
            "Завантажте її у вікні адреси для слайсера."
        ),
        "old_farm": "Ця ферма старша за плагін: файли йдуть нестиснутими й одним запитом.",
        "device": "{profile} на фермі",
        "no_farm": "Ферма не відповідає за адресою {address}: {reason}",
        "wrong_key": (
            "Ферма не прийняла адресу або ключ. "
            "Перевірте їх у налаштуваннях Plastic Barrel профілю принтера."
        ),
        "not_a_farm_address": (
            "Адреса в профілі принтера не є адресою ферми для слайсера. "
            "Скопіюйте її з вікна адреси для слайсера на фермі."
        ),
        "host_not_a_farm_address": (
            "У цьому профілі принтера плагін не має власної адреси ферми, а хост принтера в профілі "
            "не є нею. У профілі натисніть «Configure…» біля «Capabilities» і вставте налаштування "
            "з вікна адреси для слайсера на фермі."
        ),
        "no_address": "Вставте адресу ферми й ключ у налаштування Plastic Barrel профілю принтера.",
        "no_key": "Немає ключа ферми. Вставте його в налаштування Plastic Barrel профілю принтера.",
        "device_no_address": "Plastic Barrel: адресу ферми не задано",
        "device_host_not_a_farm_address": "Plastic Barrel: адресу ферми не задано",
        "device_no_key": "Plastic Barrel: ключ ферми не задано",
        "device_not_a_farm_address": "Plastic Barrel: це не адреса ферми для слайсера",
        "device_refused": "Plastic Barrel: ферма не прийняла ключ",
        "device_no_farm": "Plastic Barrel: ферма не відповідає",
        "settings_intro": (
            "Скопіюйте адресу й ключ на фермі: «Моделі принтерів», «Показати адресу». "
            "Якщо вставити весь фрагмент у будь-яке поле, заповняться обидва."
        ),
        "settings_address": "Адреса для слайсера",
        "settings_key": "Ключ",
        "settings_send_project": "Надсилати проєкт із кожною плитою",
        "settings_bad_address": "Адреса закінчується на /slicer/ і код, як її показує ферма.",
        "settings_save": "Зберегти",
        "settings_saved": (
            "Збережено. Закрийте це вікно й збережіть профіль принтера; "
            "пристрій у вікні надсилання покаже, що відповіла ферма."
        ),
        "last_check": "Остання перевірка: {result}",
        "no_plate_gcode": "У нарізаному файлі немає G-коду для плити {plate}.",
        "too_many_failures": "Ферма перестала відповідати, поки йшов файл: {reason}",
        "sending_project": "Надсилання проєкту {percent} %",
        "project_not_sent": "Файл надіслано; проєкт не надіслано: {reason}",
        "export_timed_out": "OrcaSlicer не зберіг копію проєкту за хвилину",
        "cancelled": "надсилання скасовано",
        "window_title": "Куди йде {plate} проєкту «{project}»?",
        "plate_number": "плита {number}",
        "plate_named": "плита «{name}»",
        "linked": "пов’язана",
        "proposed": "пропонує ферма",
        "another_plate": "Інша плита…",
        "which_plate": "Плита",
        "new_plate": "Нова плита",
        "new_plate_name": "Назва нової плити",
        "decide_on_farm": "Вирішити на фермі",
        "decide_on_farm_hint": "Файл чекатиме у «Файлах, що чекають».",
        "new_version": "Одразу нова версія",
        "new_version_hint": "Якщо об’єкти й філаменти ті самі, що в найновішій версії.",
        "remember": "Запам’ятати для цієї плити слайсера",
        "send": "Надіслати",
        "cancel": "Скасувати",
        "version": "версія {number}",
        "service_plate": "Сервісна плита, без деталей",
        "print_once": "Надрукувати один раз",
        "print_once_hint": "Без плити й деталей. Файл лишиться на фермі серед разових файлів.",
        "pick_on_farm": "Вибрати на фермі",
        "pick_on_farm_hint": "Файл чекатиме серед разових файлів, звідти його запустить людина.",
        "print_on": "Надрукувати на {printer}",
        "printer_free": "Вільний",
        "filament_left": "лишилось близько {left} г",
        "filament_low": "лишилось близько {left} г, файлу потрібно {needed} г",
        "printing_until": "Друкує, до {time}",
        "one_off_started": "{name}: запускається на {printer}",
        "one_off_power": "{name}: друк на {printer} запуститься сам, коли буде живлення",
        "one_off_refused": "{printer}: {reason}. Файл чекає серед разових файлів.",
        "one_off_refused_alone": "{reason}. Файл чекає серед разових файлів.",
        "one_off_waiting": "{name} чекає серед разових файлів",
    },
}


def text(language: str, key: str, **values: object) -> str:
    """A message in the farm's language, English when the farm names another one."""
    strings = STRINGS.get(language, STRINGS["en"])
    return strings.get(key, STRINGS["en"][key]).format(**values)


class FarmError(Exception):
    """The farm answered with an error, or did not answer at all (status 0)."""

    def __init__(self, status: int, code: str | None, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message

    @property
    def retryable(self) -> bool:
        """A network failure or a server error: worth trying again."""
        return self.status == 0 or self.status >= 500


class Cancelled(Exception):
    """The person cancelled the send."""


@dataclass(frozen=True)
class Address:
    """A slicer address: where the farm answers for one person and printer profile, and its key."""

    base: str
    key: str

    def url(self, path: str) -> str:
        return f"{self.base}/{path}"

    @property
    def farm(self) -> str:
        """The farm's own web page."""
        parts = urllib.parse.urlsplit(self.base)
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc, "/", "", ""))


def address_from(print_host: str, port: str, use_ssl: bool, key: str) -> Address | None:
    """The slicer address in a printer profile's host, such as
    ``https://farm.example/slicer/Xy3`` or ``farm.local:8080/slicer/Xy3/``; None without a
    ``/slicer/<segment>`` path."""
    host = print_host.strip()
    if host == "":
        return None
    if "://" not in host:
        host = ("https://" if use_ssl else "http://") + host
    parts = urllib.parse.urlsplit(host)
    segments = [s for s in parts.path.split("/") if s != ""]
    if len(segments) != 2 or segments[0] != "slicer":
        return None
    netloc = parts.netloc
    if port.strip() != "" and parts.port is None:
        netloc = f"{netloc}:{port.strip()}"
    base = urllib.parse.urlunsplit((parts.scheme, netloc, "/" + "/".join(segments), "", ""))
    return Address(base=base, key=key)


class Farm:
    """The farm's routes under a slicer address. Requests go through http.client rather than
    urllib: OrcaSlicer 2.5.1 keeps the person's network grant for the exact URL of a urllib
    request, but for the host of an http.client connection, so one grant covers every route."""

    def __init__(self, address: Address, timeout: float = 60.0):
        self.address = address
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        body: bytes | object | None = None,
        content_type: str | None = None,
        length: int | None = None,
    ) -> dict:
        headers = {"X-Api-Key": self.address.key, "Accept": "application/json"}
        if content_type is not None:
            headers["Content-Type"] = content_type
        if length is not None:
            headers["Content-Length"] = str(length)
        url = urllib.parse.urlsplit(self.address.url(path))
        connection_class = (
            http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
        )
        connection = connection_class(url.hostname, url.port, timeout=self.timeout)
        target = url.path + (f"?{url.query}" if url.query else "")
        try:
            connection.request(method, target, body=body, headers=headers)  # type: ignore[arg-type]
            response = connection.getresponse()
            raw = response.read()
            status, reason = response.status, response.reason
        except Exception as error:  # noqa: BLE001 - the network, TLS, or OrcaSlicer refusing access
            raise FarmError(0, None, str(error) or type(error).__name__) from None
        finally:
            connection.close()
        if status >= 400:
            raise farm_error(status, raw)
        if status >= 300:
            raise FarmError(status, None, f"The farm answered {status} {reason}")
        return json.loads(raw) if raw else {}

    def _json(self, method: str, path: str, payload: dict) -> dict:
        return self._request(method, path, json.dumps(payload).encode(), "application/json")

    def info(self) -> dict:
        return self._request("GET", "farm/info")

    def open_session(self, payload: dict) -> dict:
        return self._json("POST", "farm/sessions", payload)

    def send_part(self, session_id: str, offset: int, part: bytes) -> dict:
        return self._request(
            "PATCH",
            f"farm/sessions/{session_id}?offset={offset}",
            part,
            "application/octet-stream",
        )

    def finish(self, session_id: str) -> dict:
        return self._request("POST", f"farm/sessions/{session_id}/finish")

    def session(self, session_id: str) -> dict:
        return self._request("GET", f"farm/sessions/{session_id}")

    def lookup(self, payload: dict) -> dict:
        return self._json("POST", "farm/plate-links/lookup", payload)

    def open_project_session(self, path: str, payload: dict) -> dict:
        """A project session at ``farm/plate-versions/<id>/project/sessions`` or
        ``farm/uploads/<id>/project/sessions``."""
        return self._json("POST", path, payload)

    def upload_plain(self, name: str, body_path: str, boundary: str, print_: bool) -> dict:
        """The OctoPrint upload of a slicer without the plugin: one multipart request."""
        size = os.path.getsize(body_path)
        with open(body_path, "rb") as body:
            return self._request(
                "POST",
                "api/files/local",
                body,
                f"multipart/form-data; boundary={boundary}",
                size,
            )


def farm_error(status: int, raw: bytes) -> FarmError:
    """The farm's error body as a `FarmError`; another server's answer keeps its status."""
    try:
        body = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        body = None
    if isinstance(body, dict) and isinstance(body.get("error"), str):
        code = body.get("code")
        return FarmError(status, code if isinstance(code, str) else None, body["error"])
    return FarmError(status, None, f"HTTP {status}")


def plate_member(archive: zipfile.ZipFile, plate: int) -> str | None:
    """The gcode of `plate` in a ``.gcode.3mf``; the only one when the archive has a single plate
    under another number, as OrcaSlicer's own Moonraker agent does. None otherwise."""
    wanted = f"Metadata/plate_{plate}.gcode"
    names = archive.namelist()
    if wanted in names:
        return wanted
    plates = [n for n in names if n.startswith("Metadata/plate_") and n.endswith(".gcode")]
    return plates[0] if len(plates) == 1 else None


def _metadata(node: ElementTree.Element) -> dict[str, str]:
    return {m.get("key", ""): m.get("value", "") for m in node.findall("metadata")}


def _config(archive: zipfile.ZipFile, member: str) -> ElementTree.Element | None:
    try:
        return ElementTree.fromstring(archive.read(member))
    except (KeyError, ElementTree.ParseError):
        return None


def slicer_plate(archive: zipfile.ZipFile, plate: int) -> tuple[str, list[str]]:
    """The plate's key and its object names in a ``.gcode.3mf``: the key is the plate's name when
    the person named it in OrcaSlicer, otherwise ``#<number>``; the objects come from
    ``slice_info.config``, without the ones the slice skipped."""
    key = f"#{plate}"
    settings = _config(archive, "Metadata/model_settings.config")
    for node in [] if settings is None else settings.iter("plate"):
        meta = _metadata(node)
        if meta.get("plater_id") == str(plate):
            name = meta.get("plater_name", "").strip()
            if name != "":
                key = name
            break
    objects: list[str] = []
    info = _config(archive, "Metadata/slice_info.config")
    plates = [] if info is None else info.findall("plate")
    for node in plates:
        if _metadata(node).get("index") == str(plate) or len(plates) == 1:
            objects = [
                o.get("name", "")
                for o in node.findall("object")
                if o.get("skipped") != "true" and o.get("name", "") != ""
            ]
            break
    return key, objects


def plate_filament_g(archive: zipfile.ZipFile, plate: int) -> list[float] | None:
    """The grams of each filament the plate uses, as the slicer counted them in
    ``slice_info.config``; None when the file does not say."""
    info = _config(archive, "Metadata/slice_info.config")
    plates = [] if info is None else info.findall("plate")
    for node in plates:
        if _metadata(node).get("index") == str(plate) or len(plates) == 1:
            grams = []
            for filament in node.findall("filament"):
                try:
                    grams.append(float(filament.get("used_g", "")))
                except ValueError:
                    continue
            return grams or None
    return None


def project_name(job_name: str, source_path: str) -> str:
    """The project's name as the farm keys its plates: the job's name, which is the project's
    file name, without its suffix."""
    return file_name(job_name, source_path)[: -len(".gcode")]


def file_name(project_name: str, source_path: str) -> str:
    """The name the farm gets: the job's name ending in ``.gcode``, as a plain Send names it."""
    name = bare_name(project_name.strip() or os.path.basename(source_path))
    return (name or "print") + ".gcode"


def bare_name(name: str) -> str:
    """A file's name without its suffixes and what the farm's file names cannot hold."""
    for suffix in (".3mf", ".gcode"):
        if name.lower().endswith(suffix):
            name = name[: -len(suffix)]
    name = "".join("_" if ord(c) < 0x20 or c in '"#;*/\\' else c for c in name)
    return name.lstrip(". ")[:240]


def names_project(job_name: str) -> bool:
    """Whether the job has a name. OrcaSlicer loses a name its locale cannot write: the Linux
    AppImage runs in the C locale, so a project called "Котяча вудка" sends ``.gcode.3mf`` and
    prints as an empty name. What `file_name` then falls back to is shared by every such project,
    so no slicer plate may be found or remembered by it."""
    return bare_name(job_name.strip()) != ""


def saved_name(project_path: str, archive: zipfile.ZipFile, plate: int) -> str:
    """The name OrcaSlicer would give the job of a saved project: its file's name, then the plate's
    name, or its number when the project has several plates, less the characters its send dialogs
    drop. Empty for a project never saved. A plate's name with a slash is the one difference:
    OrcaSlicer keeps only what follows the slash, which no longer names the project."""
    name = bare_name(os.path.basename(project_path))
    if name == "":
        return ""
    key, _ = slicer_plate(archive, plate)
    if key != f"#{plate}":
        name = f"{name}_{key}"
    else:
        settings = _config(archive, "Metadata/model_settings.config")
        if settings is not None and len(settings.findall("plate")) > 1:
            name = f"{name}_plate_{plate}"
    return "".join(c for c in name if c not in '<>[]:/\\|?*"')


Progress = Callable[[str, int], None]


class Sender:
    """One send of a plate's gcode to the farm."""

    def __init__(
        self,
        farm: Farm,
        work_dir: str,
        sleep: Callable[[float], None] = time.sleep,
        retry_delays: tuple[float, ...] = RETRY_DELAYS,
        poll_seconds: float = POLL_SECONDS,
        language: str = "en",
    ):
        self.farm = farm
        self.language = language
        self.work_dir = work_dir
        self.sleep = sleep
        self.retry_delays = retry_delays
        self.poll_seconds = poll_seconds

    def send(
        self,
        source: str,
        plate: int,
        name: str,
        print_: bool,
        info: dict | None,
        progress: Progress,
        cancelled: Callable[[], bool],
        fields: dict | None = None,
    ) -> dict:
        """Sends the plate's gcode and answers what the farm made of it: the session's ``result``,
        or ``{"kind": "plain"}`` for a farm without sessions (``info`` None). ``fields`` go into the
        session's opening body: the slicer plate and where it goes."""
        language = self.language
        os.makedirs(self.work_dir, exist_ok=True)
        temp = os.path.join(self.work_dir, f"outgoing-{uuid.uuid4().hex}.tmp")
        try:
            with zipfile.ZipFile(source) as archive:
                member = plate_member(archive, plate)
                if member is None:
                    raise FarmError(-1, None, text(language, "no_plate_gcode", plate=plate))
                if info is None:
                    return self._send_plain(archive, member, name, print_, temp, progress)
                progress(text(language, "compressing"), 0)
                plain_size = self._compress(archive, member, temp, cancelled)
            return self._send_session(
                temp, plain_size, name, print_, info, language, progress, cancelled, fields or {}
            )
        finally:
            try:
                os.remove(temp)
            except FileNotFoundError:
                pass

    def _compress(
        self, archive: zipfile.ZipFile, member: str, temp: str, cancelled: Callable[[], bool]
    ) -> int:
        plain_size = 0
        with archive.open(member) as plain, open(temp, "wb") as raw:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, compresslevel=GZIP_LEVEL, mtime=0) as packed:
                while chunk := plain.read(CHUNK_BYTES):
                    if cancelled():
                        raise Cancelled()
                    packed.write(chunk)
                    plain_size += len(chunk)
        return plain_size

    def _send_session(
        self,
        temp: str,
        plain_size: int,
        name: str,
        print_: bool,
        info: dict,
        language: str,
        progress: Progress,
        cancelled: Callable[[], bool],
        fields: dict,
    ) -> dict:
        size = os.path.getsize(temp)
        opened = self.farm.open_session(
            {
                "name": name,
                "sizeBytes": size,
                "plainSizeBytes": plain_size,
                "encoding": "gzip",
                "print": print_,
                **fields,
            }
        )
        return self._upload(opened, temp, info, language, "sending", progress, cancelled)

    def send_project(
        self,
        path: str,
        route: str,
        name: str,
        info: dict,
        progress: Progress,
        cancelled: Callable[[], bool],
    ) -> dict:
        """Sends a project 3MF as it is (a 3MF is a zip already) to a version or a waiting upload,
        accepting the differences the farm finds; answers the session's ``result``."""
        language = self.language
        opened = self.farm.open_project_session(
            route, {"name": name, "sizeBytes": os.path.getsize(path), "accept": "mismatch"}
        )
        return self._upload(opened, path, info, language, "sending_project", progress, cancelled)

    def _upload(
        self,
        opened: dict,
        temp: str,
        info: dict,
        language: str,
        label: str,
        progress: Progress,
        cancelled: Callable[[], bool],
    ) -> dict:
        """Sends the file in parts to an open session, resuming after a dropped part, then finishes
        it and waits until the farm has read it."""
        size = os.path.getsize(temp)
        session_id = opened["id"]
        part_bytes = int(opened.get("partBytes") or info.get("partSizeBytes") or 8 * 1024 * 1024)
        offset = int(opened.get("offsetBytes", 0))
        failures = 0
        with open(temp, "rb") as packed:
            while offset < size:
                if cancelled():
                    raise Cancelled()
                progress(text(language, label, percent=offset * 100 // size), offset * 100 // size)
                packed.seek(offset)
                part = packed.read(part_bytes)
                try:
                    offset = int(self.farm.send_part(session_id, offset, part)["offsetBytes"])
                    failures = 0
                except FarmError as error:
                    if error.code == "wrong_offset":
                        offset = self._offset(session_id)
                        continue
                    if not error.retryable:
                        raise
                    failures = self._wait(failures, error, language, cancelled)
                    offset = self._resync(session_id, failures, language, cancelled)
        progress(text(language, label, percent=100), 100)
        return self._finish(session_id, language, progress, cancelled)

    def _offset(self, session_id: str) -> int:
        return int(self.farm.session(session_id)["offsetBytes"])

    def _resync(
        self, session_id: str, failures: int, language: str, cancelled: Callable[[], bool]
    ) -> int:
        """Where the farm's copy of the file has come to, asked until it answers."""
        while True:
            try:
                return self._offset(session_id)
            except FarmError as error:
                if not error.retryable:
                    raise
                failures = self._wait(failures, error, language, cancelled)

    def _wait(
        self, failures: int, error: FarmError, language: str, cancelled: Callable[[], bool]
    ) -> int:
        if failures >= len(self.retry_delays):
            raise FarmError(error.status, error.code, text(language, "too_many_failures", reason=error.message))
        if cancelled():
            raise Cancelled()
        self.sleep(self.retry_delays[failures])
        return failures + 1

    def _finish(
        self, session_id: str, language: str, progress: Progress, cancelled: Callable[[], bool]
    ) -> dict:
        progress(text(language, "reading"), 100)
        failures = 0
        state = None
        while state is None:
            try:
                state = self.farm.finish(session_id)
            except FarmError as error:
                if not error.retryable:
                    raise
                failures = self._wait(failures, error, language, cancelled)
        while state.get("state") in ("receiving", "processing"):
            if cancelled():
                raise Cancelled()
            self.sleep(self.poll_seconds)
            try:
                state = self.farm.session(session_id)
                failures = 0
            except FarmError as error:
                if not error.retryable:
                    raise
                failures = self._wait(failures, error, language, cancelled)
        if state.get("state") == "failed":
            failure = state.get("error") or {}
            raise FarmError(
                int(failure.get("status", 500)),
                failure.get("code"),
                str(failure.get("message", "The farm could not take the file")),
            )
        return state.get("result") or {}

    def _send_plain(
        self,
        archive: zipfile.ZipFile,
        member: str,
        name: str,
        print_: bool,
        temp: str,
        progress: Progress,
    ) -> dict:
        boundary = "plastic-barrel-" + uuid.uuid4().hex
        safe = name.replace('"', "_")
        with open(temp, "wb") as body, archive.open(member) as plain:
            body.write(
                (
                    f"--{boundary}\r\n"
                    f'Content-Disposition: form-data; name="file"; filename="{safe}"\r\n'
                    "Content-Type: application/octet-stream\r\n\r\n"
                ).encode()
            )
            shutil.copyfileobj(plain, body, CHUNK_BYTES)
            body.write(
                (
                    f"\r\n--{boundary}\r\n"
                    'Content-Disposition: form-data; name="print"\r\n\r\n'
                    f"{'true' if print_ else 'false'}\r\n--{boundary}--\r\n"
                ).encode()
            )
        progress(text("en", "sending", percent=0), 0)
        self.farm.upload_plain(name, temp, boundary, print_)
        return {"kind": "plain"}


def outcome_message(language: str, result: dict, name: str) -> str | None:
    """What the notification after a send says about the file."""
    kind = result.get("kind")
    if kind == "waiting":
        return text(language, "waiting", name=name)
    if kind == "version_added":
        number = result.get("versionNumber", "")
        # A version after the first copies the object and slot maps of the one before.
        key = "version_added_copied" if isinstance(number, int) and number > 1 else "version_added"
        return text(language, key, plate=result.get("plateName", ""), number=number)
    if kind == "already":
        return text(
            language, "already", plate=result.get("plateName", ""), number=result.get("versionNumber", "")
        )
    if kind == "one_off":
        start = result.get("start")
        if not isinstance(start, dict):
            return text(language, "one_off_waiting", name=name)
        printer = start.get("printerName")
        refusal = one_off_refusal(result)
        if refusal is not None:
            if isinstance(printer, str) and printer != "":
                # "Tiger: plate not cleared." The farm's words start a sentence of their own.
                return text(language, "one_off_refused", printer=printer, reason=refusal[:1].lower() + refusal[1:])
            return text(language, "one_off_refused_alone", reason=refusal)
        key = "one_off_power" if start.get("waitingForPower") is True else "one_off_started"
        return text(language, key, name=name, printer=printer or "")
    return None


def one_off_refusal(result: dict) -> str | None:
    """The farm's words for why a one-off file did not start on the printer chosen in the window;
    None when it started or no printer was chosen."""
    start = result.get("start") if result.get("kind") == "one_off" else None
    if not isinstance(start, dict) or (start.get("runId") is not None and not start.get("refusals")):
        return None
    refusals = start.get("refusals") or [{}]
    return str(refusals[0].get("words") or "")


def newer(farm_version: object, own: str = VERSION) -> bool:
    """Whether the farm serves a newer plugin than this one."""

    def parts(version: str) -> tuple[int, ...]:
        try:
            return tuple(int(p) for p in version.split("."))
        except ValueError:
            return ()

    return isinstance(farm_version, str) and parts(farm_version) > parts(own)


WINDOW_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
body{margin:0;padding:18px 20px;}
h1{font-size:15px;margin:0 0 14px;}
fieldset{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;}
label{display:flex;align-items:flex-start;gap:8px;padding:5px 0;cursor:pointer;}
label input[type=radio],label input[type=checkbox]{margin:2px 0 0;accent-color:var(--orca-accent);}
label.dim{opacity:.5;cursor:default;}
.note{color:var(--orca-muted);font-size:12px;}
.sub{margin:0 0 4px 24px;display:flex;flex-direction:column;gap:4px;}
.sub select,.sub input[type=text]{width:100%;box-sizing:border-box;padding:5px 6px;}
.rule{border-top:1px solid var(--orca-border);margin:8px 0 4px;}
.boxes{border-top:1px solid var(--orca-border);margin-top:12px;padding-top:8px;}
.actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;}
button.quiet{background:transparent;color:var(--orca-fg);border-color:var(--orca-border);}
[hidden]{display:none!important;}
</style></head><body>
<script id="pb-data" type="application/json">__DATA__</script>
<form id="where"><h1 id="title"></h1><fieldset id="choices"></fieldset>
<div class="boxes" id="boxes">
<label id="auto-row"><input type="checkbox" id="auto" checked><span><span id="auto-text"></span><br><span class="note" id="auto-hint"></span></span></label>
<label id="remember-row"><input type="checkbox" id="remember" checked><span id="remember-text"></span></label>
</div>
<div class="actions"><button type="button" class="quiet" id="cancel"></button><button type="submit" id="send"></button></div>
</form>
<script>
(function () {
  var data = JSON.parse(document.getElementById('pb-data').textContent);
  var s = data.strings;
  function el(tag, props, kids) {
    var node = document.createElement(tag);
    for (var k in props) { if (k === 'text') node.textContent = props[k]; else node.setAttribute(k, props[k]); }
    (kids || []).forEach(function (kid) { node.appendChild(kid); });
    return node;
  }
  document.getElementById('title').textContent = data.title;
  document.getElementById('auto-text').textContent = s.new_version;
  document.getElementById('auto-hint').textContent = s.new_version_hint;
  document.getElementById('remember-text').textContent = s.remember;
  document.getElementById('cancel').textContent = s.cancel;
  var choices = document.getElementById('choices');
  function option(parent, group, value, title, note, checked, disabled) {
    var input = el('input', { type: 'radio', name: group, value: value });
    if (checked) input.checked = true;
    if (disabled) input.disabled = true;
    var words = el('span', {}, [el('span', { text: title })]);
    if (note) { words.appendChild(el('br')); words.appendChild(el('span', { 'class': 'note', text: note })); }
    parent.appendChild(el('label', disabled ? { 'class': 'dim' } : {}, [input, words]));
    return input;
  }
  function radio(value, title, note) { return option(choices, 'choice', value, title, note, value === data.chosen, false); }
  var select = null, name = null, service = null, other = null, fresh = null, once = null;
  if (data.canConfirm) {
    data.offered.forEach(function (plate) { radio('plate:' + plate.plateId, plate.plateName, plate.note); });
    radio('other', s.another_plate);
    select = el('select', { id: 'other-plate', 'aria-label': s.which_plate });
    data.plates.forEach(function (plate) { select.appendChild(el('option', { value: plate.id, text: plate.label })); });
    other = el('div', { 'class': 'sub', id: 'other-sub' }, [select]);
    choices.appendChild(other);
    radio('new', s.new_plate);
    name = el('input', { type: 'text', id: 'new-name', 'aria-label': s.new_plate_name, placeholder: s.new_plate_name, value: data.newPlateName });
    fresh = el('div', { 'class': 'sub', id: 'new-sub' }, [name]);
    if (data.servicePlate) {
      service = el('input', { type: 'checkbox', id: 'service' });
      fresh.appendChild(el('label', { id: 'service-row' }, [service, el('span', { text: s.service_plate })]));
    }
    choices.appendChild(fresh);
  }
  radio('farm', s.decide_on_farm, s.decide_on_farm_hint);
  if (data.printOnce) {
    choices.appendChild(el('div', { 'class': 'rule' }));
    radio('once', s.print_once, s.print_once_hint);
    once = el('div', { 'class': 'sub', id: 'once-sub' });
    data.printers.forEach(function (printer) {
      option(once, 'printer', printer.id, printer.name, printer.line, printer.id === data.chosenPrinter, !printer.enabled);
    });
    option(once, 'printer', 'pick', s.pick_on_farm, s.pick_on_farm_hint, data.chosenPrinter === 'pick', false);
    choices.appendChild(once);
  }
  function current() { var c = document.querySelector('input[name=choice]:checked'); return c ? c.value : 'farm'; }
  function printer() { var p = document.querySelector('input[name=printer]:checked'); return p ? p.value : 'pick'; }
  function target() {
    var c = current();
    if (c.indexOf('plate:') === 0) return c.slice(6);
    if (c === 'other') return select.value;
    return null;
  }
  function update() {
    var c = current();
    if (other) other.hidden = c !== 'other';
    if (fresh) fresh.hidden = c !== 'new';
    if (once) once.hidden = c !== 'once';
    // Print once makes no version and keeps its own choice: the plate boxes have nothing to do.
    document.getElementById('boxes').hidden = c === 'farm' || c === 'once';
    var linked = data.linked && target() === data.linked.plateId;
    document.getElementById('remember-row').hidden = !data.canRemember || !!linked;
    var send = document.getElementById('send');
    var chosen = null;
    if (c === 'once') data.printers.forEach(function (p) { if (p.id === printer()) chosen = p; });
    send.textContent = chosen ? chosen.button : s.send;
    send.disabled = c === 'new' && name.value.trim() === '';
  }
  Array.prototype.forEach.call(document.querySelectorAll('input[name=choice],input[name=printer]'), function (input) {
    input.addEventListener('change', update);
  });
  if (select) select.addEventListener('change', update);
  if (name) name.addEventListener('input', update);
  update();
  document.getElementById('cancel').addEventListener('click', function () { window.orca.close(); });
  document.addEventListener('keydown', function (event) { if (event.key === 'Escape') window.orca.close(); });
  document.getElementById('where').addEventListener('submit', function (event) {
    event.preventDefault();
    var c = current();
    if (c === 'once') {
      window.orca.submit({ choice: 'once', printerId: printer() === 'pick' ? null : printer() });
      return;
    }
    var answer = { choice: c === 'new' ? 'new' : c === 'farm' ? 'farm' : 'plate',
      autoVersion: document.getElementById('auto').checked,
      remember: document.getElementById('remember').checked };
    if (answer.choice === 'plate') answer.plateId = target();
    if (answer.choice === 'new') {
      answer.newPlateName = name.value;
      answer.service = !!(service && service.checked);
    }
    window.orca.submit(answer);
  });
  var first = document.querySelector('input[name=choice]:checked');
  if (first) first.focus();
})();
</script></body></html>
"""


def plate_label(language: str, key: str) -> str:
    """A slicer plate as the window names it: "plate 1", or the name the person gave it."""
    number = key[1:] if key.startswith("#") and key[1:].isdigit() else None
    if number is not None:
        return text(language, "plate_number", number=number)
    return text(language, "plate_named", name=key)


def _grams(value: object) -> int:
    return int(float(value) + 0.5)  # type: ignore[arg-type]


def _clock(iso: str, tz: datetime.tzinfo | None) -> str | None:
    """An instant from the farm as the slicer's clock shows it: "18:40"."""
    try:
        return datetime.datetime.fromisoformat(iso).astimezone(tz).strftime("%H:%M")
    except (TypeError, ValueError):
        return None


def spool_words(spool: dict) -> str:
    """A loaded spool in a few words: "PLA orange" for a colour typed by hand, the filament's name
    for a Spoolman spool, whose colour is a hex code nobody reads."""
    material = str(spool.get("material") or "")
    colour = str(spool.get("colour") or "")
    hex_code = re.fullmatch(r"[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?", colour) is not None
    extra = colour if colour != "" and not hex_code else str(spool.get("name") or "")
    if extra != "" and material.lower() in extra.lower():
        return extra
    return " ".join(part for part in (material, extra) if part != "")


def printer_line(language: str, printer: dict, tz: datetime.tzinfo | None = None) -> str:
    """What the window says under a printer of **Print once**: "Free · PLA orange, about 640 g
    left" for one that can start, else why not in the farm's words, or "Printing, until 18:40" in
    the window's own."""
    refusals = printer.get("refusals") or []
    if refusals or printer.get("canStart") is not True:
        first = refusals[0] if refusals else {}
        ends = printer.get("endsAt")
        clock = _clock(ends, tz) if first.get("code") == "printing" and isinstance(ends, str) else None
        if clock is not None:
            return text(language, "printing_until", time=clock)
        return str(first.get("words") or "")
    parts = [text(language, "printer_free")]
    spool = printer.get("spool")
    if isinstance(spool, dict):
        filament = spool_words(spool)
        low = printer.get("lowFilament")
        left = spool.get("remainingG")
        if isinstance(low, dict):
            # Too little for the file only warns: the printer stays a choice, as in the start dialog.
            filament += ", " + text(
                language, "filament_low", left=_grams(low.get("remainingG", 0)), needed=_grams(low.get("neededG", 0))
            )
        elif isinstance(left, (int, float)):
            filament += ", " + text(language, "filament_left", left=_grams(left))
        if filament != "":
            parts.append(filament)
    return " · ".join(parts)


def window_html(
    language: str,
    project: str,
    key: str,
    lookup: dict,
    can_confirm: bool = True,
    can_upload: bool | None = None,
    can_start: bool = False,
    tz: datetime.tzinfo | None = None,
    can_remember: bool = True,
) -> str:
    """The window that asks where a slicer plate goes, in OrcaSlicer's theme. The plate choices
    need `files.confirm`; **Print once** needs `files.upload` and a farm that keeps one-off files
    (`can_upload` None for an older one), its printers `prints.start`. It opens on the linked
    plate, else on a remembered **Print once**, else on the farm's proposal, else on **Decide on
    the farm**. A send that names no project cannot remember its plate (`can_remember`)."""
    linked = lookup.get("linked") if can_confirm else None
    proposed = lookup.get("proposed") if can_confirm else None
    offered = []
    if linked:
        offered.append({**linked, "note": text(language, "linked")})
    if proposed and (not linked or proposed.get("plateId") != linked.get("plateId")):
        offered.append({**proposed, "note": text(language, "proposed")})
    print_once = can_upload is True
    printers = [
        {
            "id": printer.get("id"),
            "name": printer.get("name", ""),
            "line": printer_line(language, printer, tz),
            "enabled": printer.get("canStart") is True,
            "button": text(language, "print_on", printer=printer.get("name", "")),
        }
        for printer in (lookup.get("printers") or [] if print_once and can_start else [])
    ]
    free = [printer["id"] for printer in printers if printer["enabled"]]
    chosen_printer = free[0] if free else "pick"
    remembered = lookup.get("oneOff") if print_once else None
    if linked:
        chosen = f"plate:{linked.get('plateId')}"
    elif isinstance(remembered, dict):
        # The same printer when it can start, else the first that can, else Pick on the farm
        # (plain printing 3.4); a remembered Pick on the farm stays.
        chosen = "once"
        printer_id = remembered.get("printerId")
        if printer_id is None:
            chosen_printer = "pick"
        elif printer_id in free:
            chosen_printer = printer_id
    elif offered:
        chosen = f"plate:{offered[0]['plateId']}"
    else:
        chosen = "farm"
    plates = [
        {
            "id": plate.get("id"),
            "label": plate.get("name", "")
            + (
                ""
                if plate.get("newestVersion") is None
                else f" ({text(language, 'version', number=plate['newestVersion'])})"
            ),
        }
        for plate in lookup.get("plates") or []
    ]
    strings = STRINGS.get(language, STRINGS["en"])
    data = {
        "title": text(language, "window_title", plate=plate_label(language, key), project=project),
        "canConfirm": can_confirm,
        "linked": linked,
        "offered": offered,
        "chosen": chosen,
        "canRemember": can_remember,
        "showRemember": can_remember and (not linked or chosen != f"plate:{linked.get('plateId')}"),
        "plates": plates,
        "newPlateName": project if key.startswith("#") else f"{project} {key}",
        # A farm that keeps one-off files also makes service plates.
        "servicePlate": can_confirm and can_upload is not None,
        "printOnce": print_once,
        "printers": printers,
        "chosenPrinter": chosen_printer,
        "strings": {k: strings.get(k, STRINGS["en"][k]) for k in STRINGS["en"]},
    }
    # Inside a script element "</" would end it early.
    blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return WINDOW_HTML.replace("__DATA__", blob)


SETTINGS_HTML = """<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>
body{margin:0;padding:18px 20px;background:var(--orca-bg);color:var(--orca-fg);font-family:var(--orca-font);font-size:13px;}
p{margin:0 0 14px;color:var(--orca-muted);line-height:1.4;}
label.field{display:block;margin:0 0 12px;}
label.field span{display:block;margin:0 0 4px;}
input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid var(--orca-border);border-radius:4px;background:var(--orca-bg);color:var(--orca-fg);font:inherit;}
label.check{display:flex;gap:8px;align-items:center;margin:4px 0 0;}
input[type=checkbox]{accent-color:var(--orca-accent);margin:0;}
.error{color:#e5484d;margin:4px 0 0;}
.actions{display:flex;justify-content:flex-end;align-items:center;gap:12px;margin-top:18px;}
#status{color:var(--orca-muted);}
button{padding:6px 16px;border-radius:4px;border:1px solid var(--orca-accent);background:var(--orca-accent);color:var(--orca-accent-fg);font:inherit;cursor:pointer;}
button:disabled{opacity:.5;cursor:default;}
[hidden]{display:none!important;}
</style></head><body>
<script id="pb-data" type="application/json">__DATA__</script>
<form id="settings" autocomplete="off">
<p id="intro"></p>
<p id="last-check" hidden></p>
<label class="field"><span id="address-label"></span><input type="text" id="address" spellcheck="false" placeholder="https://farm.example/slicer/…">
<span class="error" id="address-error" hidden></span></label>
<label class="field"><span id="key-label"></span><input type="password" id="apiKey" spellcheck="false"></label>
<label class="check"><input type="checkbox" id="send-project"><span id="send-project-label"></span></label>
<div class="actions"><span id="status" role="status"></span><button type="submit" id="save"></button></div>
</form>
<script>
(function () {
  var s = JSON.parse(document.getElementById('pb-data').textContent);
  var address = document.getElementById('address');
  var key = document.getElementById('apiKey');
  var sendProject = document.getElementById('send-project');
  var error = document.getElementById('address-error');
  var status = document.getElementById('status');
  var save = document.getElementById('save');
  var stored = {};
  var saving = false;
  document.getElementById('intro').textContent = s.settings_intro;
  var lastCheck = document.getElementById('last-check');
  lastCheck.textContent = s.last_check;
  lastCheck.hidden = s.last_check === '';
  document.getElementById('address-label').textContent = s.settings_address;
  document.getElementById('key-label').textContent = s.settings_key;
  document.getElementById('send-project-label').textContent = s.settings_send_project;
  save.textContent = s.settings_save;
  error.textContent = s.settings_bad_address;
  function valid() {
    var value = address.value.trim();
    return value === '' || /^(https?:\\/\\/)?[^\\/\\s]+\\/slicer\\/[^\\/\\s]+\\/?$/.test(value);
  }
  function check() {
    error.hidden = valid();
    save.disabled = !valid() || window.orca.getContext().readOnly === true;
  }
  function pasted(event) {
    var text = (event.clipboardData || window.clipboardData).getData('text');
    var snippet = null;
    try { snippet = JSON.parse(text); } catch (e) { return; }
    if (!snippet || typeof snippet !== 'object') return;
    event.preventDefault();
    if (typeof snippet.address === 'string') address.value = snippet.address.trim();
    if (typeof snippet.apiKey === 'string' && snippet.apiKey.trim() !== '') key.value = snippet.apiKey.trim();
    status.textContent = '';
    check();
  }
  address.addEventListener('paste', pasted);
  key.addEventListener('paste', pasted);
  address.addEventListener('input', function () { status.textContent = ''; check(); });
  key.addEventListener('input', function () { status.textContent = ''; });
  window.orca.onConfig(function (config) {
    stored = config || {};
    if (!stored.address && s.later) stored = s.later;
    address.value = typeof stored.address === 'string' ? stored.address : '';
    key.value = typeof stored.apiKey === 'string' ? stored.apiKey : '';
    sendProject.checked = stored.send_project_with_each_plate !== false;
    status.textContent = saving ? s.settings_saved : '';
    saving = false;
    check();
  });
  document.getElementById('settings').addEventListener('submit', function (event) {
    event.preventDefault();
    if (!valid()) return;
    var next = {};
    for (var name in stored) next[name] = stored[name];
    next.address = address.value.trim();
    next.apiKey = key.value.trim();
    next.send_project_with_each_plate = sendProject.checked;
    saving = true;
    window.orca.saveConfig(next);
  });
})();
</script></body></html>
"""


def settings_html(language: str, last_check: str | None = None, later: dict | None = None) -> str:
    """The form that edits the agent's settings in a printer profile, in OrcaSlicer's theme, with
    how the last look at the farm went. It starts from `later`, the settings kept under the later
    name, when OrcaSlicer has no address under the capability's own."""
    strings = STRINGS.get(language, STRINGS["en"])
    data: dict = {k: strings.get(k, STRINGS["en"][k]) for k in STRINGS["en"] if k.startswith("settings_")}
    data["later"] = later
    data["last_check"] = (
        "" if last_check is None else text(language, "last_check", result=last_check)
    )
    blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return SETTINGS_HTML.replace("__DATA__", blob)


def device_id(address: Address | None) -> str:
    """The id of the device a slicer address stands for: the farm's host as OrcaSlicer names a
    printer host (``host[:port]``). A device OrcaSlicer already knows under that id keeps its
    access code when the agent takes it over, so it is listed in the send window at once."""
    if address is None:
        return SETUP_DEVICE
    return urllib.parse.urlsplit(address.base).netloc


def project_route(result: dict) -> str | None:
    """Where the project of a send goes: the version the gcode became or already was, or the
    waiting or one-off upload, which hands it to the version it later becomes; None when the farm
    named neither."""
    kind = result.get("kind")
    if kind in ("version_added", "already") and isinstance(result.get("versionId"), str):
        return f"farm/plate-versions/{result['versionId']}/project/sessions"
    if kind in ("waiting", "one_off") and isinstance(result.get("uploadId"), str):
        return f"farm/uploads/{result['uploadId']}/project/sessions"
    return None


def session_fields(answer: dict) -> dict:
    """The window's answer as the session's opening fields."""
    choice = answer.get("choice")
    if choice == "once":
        # The window remembers Print once with its printer on its own (plain printing 3.4).
        printer_id = answer.get("printerId")
        return {
            "oneOff": {"printerId": printer_id if isinstance(printer_id, str) and printer_id != "" else None},
            "remember": True,
        }
    if choice == "plate" and isinstance(answer.get("plateId"), str) and answer["plateId"] != "":
        target = {"plateId": answer["plateId"]}
    elif choice == "new" and str(answer.get("newPlateName", "")).strip() != "":
        target = {"newPlateName": str(answer["newPlateName"]).strip()[:200]}
    else:
        return {}
    fields: dict = {"target": target}
    if choice == "new" and answer.get("service") is True:
        fields["servicePlate"] = True
    return {
        **fields,
        "autoVersion": bool(answer.get("autoVersion")),
        "remember": bool(answer.get("remember")),
    }


def preset_values(*keys: str) -> tuple[str, ...]:
    """Settings of the printer profile being edited, read from OrcaSlicer; empty when unknown."""
    try:
        bundle = orca.host.preset_bundle()
    except Exception:  # noqa: BLE001 - no GUI yet, or the API changed
        return tuple("" for _ in keys)

    def value(key: str) -> str:
        for read in (
            lambda: bundle.full_config_value(key),
            lambda: bundle.current_printer_preset().config_value(key),
        ):
            try:
                found = read()
            except Exception:  # noqa: BLE001
                continue
            if isinstance(found, str):
                return found
        return ""

    return tuple(value(key) for key in keys)


def preset_print_host() -> tuple[str, str, str]:
    """The print host, port and key of the printer profile being edited: OrcaSlicer drops the path
    of the host before it calls the agent."""
    host, port, key = preset_values("print_host", "printhost_port", "printhost_apikey")
    return host, port, key


def later_settings(entries: object) -> dict | None:
    """The settings plugins 1.4.1 and 1.4.2 left among OrcaSlicer's stored `entries`. Those without an
    address do not count: OrcaSlicer stores `get_default_config` itself when it loads a plugin."""
    for entry in entries if isinstance(entries, list) else []:
        if (
            isinstance(entry, dict)
            and entry.get("plugin_key") == PLUGIN_KEY
            and entry.get("capability") == LATER_CAPABILITY_NAME
            and isinstance(entry.get("cap_config"), dict)
            and entry["cap_config"].get(ADDRESS)
        ):
            return entry["cap_config"]
    return None


def preset_later_settings() -> dict | None:
    """`later_settings` of the printer profile being edited."""
    try:
        preset = orca.host.preset_bundle().current_printer_preset()
        # OrcaSlicer answers a text setting escaped, as it writes one into a file.
        escaped = preset.config_value("printer_plugin_config_overrides") or ""
        plain = re.sub(r"\\(.)", lambda m: {"n": "\n", "r": "\r"}.get(m[1], m[1]), escaped)
        return later_settings(json.loads(plain))
    except Exception:  # noqa: BLE001 - no GUI yet, the API changed, or nothing stored
        return None


def file_later_settings(path: str) -> dict | None:
    """`later_settings` for every printer profile, which OrcaSlicer keeps in a file of its own."""
    try:
        with open(path, encoding="utf-8") as file:
            return later_settings(json.load(file).get("config"))
    except Exception:  # noqa: BLE001 - no such file, or OrcaSlicer changed or refuses it
        return None


def orca_temp_folder(
    environment: dict | None = None, uid: int | None = None, windows: bool | None = None
) -> str:
    """The folder where OrcaSlicer keeps its working copy of a project, the `.gcode.3mf` it hands
    the agent included: the system's temporary folder as Boost finds it, per user outside
    Windows (`per_user_temp_dir` and `Model::get_backup_path` in OrcaSlicer 2.5.1). Found without
    tempfile.gettempdir(), which writes a probe file, and so would ask for a permission itself."""
    environment = os.environ if environment is None else environment
    windows = os.name == "nt" if windows is None else windows
    if windows:
        base = environment.get("TMP") or environment.get("TEMP") or environment.get("USERPROFILE") or "C:\\Windows\\Temp"
        return f"{base.rstrip(chr(92)).rstrip('/')}/orcaslicer_model"
    base = next(
        (environment[k] for k in ("TMPDIR", "TMP", "TEMP", "TEMPDIR") if environment.get(k)), "/tmp"
    )
    uid = os.getuid() if uid is None else uid
    return f"{base.rstrip('/')}/orcaslicer_{uid}/orcaslicer_model"


class PlasticBarrelAgent(orca.printer_agent.PrinterAgentBase):
    """The printer agent: one device, the farm behind the printer profile's slicer address."""

    def __init__(self) -> None:
        super().__init__()
        self.callbacks: dict[str, object] = {}
        self.selected = ""
        self.dev_id = ""
        self.address: Address | None = None
        self.address_problem: str | None = None
        # The address (or the reason there is none) the device was last announced for.
        self.discovered: tuple[Address | None, str | None] | None = None
        self.info: dict | None = None
        self.old_farm = False
        self.connected = False
        self.told_newer = False
        self.told_old_farm = False
        self.app_language = "en"
        # How the last look at the farm went, as the device is named; shown in the settings form.
        self.last_check: str | None = None
        self.lock = threading.Lock()
        self.jobs: queue.Queue = queue.Queue()
        self.worker: threading.Thread | None = None
        self.heartbeat: threading.Thread | None = None
        self.stopping = threading.Event()
        self.work_dir = os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "plastic-barrel-outgoing"
        )
        # OrcaSlicer's settings for every printer profile, beside the plugins' folders.
        self.config_file = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.json"
        )
        # What the file has under the later name; nothing writes there any more, so read once.
        self.later_settings: dict | None = None
        self.read_print_host: Callable[[], tuple[str, str, str]] = preset_print_host
        self.make_farm: Callable[[Address], Farm] = Farm
        self.sleep: Callable[[float], None] = time.sleep
        self.open_url: Callable[[str], object] = webbrowser.open

    # ---- identity ------------------------------------------------------------------------------

    def get_name(self) -> str:
        return CAPABILITY_NAME

    def get_default_config(self):
        return {ADDRESS: "", API_KEY: "", SEND_PROJECT: True}

    def has_config_ui(self):
        return True

    def get_config_ui(self):
        self._read_app_language()
        return settings_html(self.language(), self.last_check, self._later_settings())

    def settings(self) -> dict:
        """The agent's settings in the printer profile being edited; empty when it has none. Without
        an address in them, those kept under the later name count."""
        try:
            config = json.loads(self.get_config())
        except Exception:  # noqa: BLE001 - no stored config, or a host without the call
            config = None
        own = config if isinstance(config, dict) else {}
        return own if own.get(ADDRESS) else self._later_settings() or own

    def _later_settings(self) -> dict | None:
        in_profile = preset_later_settings()
        if in_profile is not None:
            return in_profile
        if self.later_settings is None:
            self.later_settings = file_later_settings(self.config_file) or {}
        return self.later_settings or None

    def send_project_enabled(self) -> bool:
        """The setting **Send the project with each plate**, on unless the person turned it off."""
        return self.settings().get(SEND_PROJECT, True) is not False

    def resolve(self, access_code: str = "") -> tuple[Address | None, str | None]:
        """The farm's slicer address and key: the agent's settings in the printer profile, else the
        physical printer's host and key, else the access code the person gave OrcaSlicer. Answers
        the reason instead when there is no usable address."""
        settings = self.settings()
        print_host, port, preset_key = self.read_print_host()
        configured = str(settings.get(ADDRESS) or "").strip()
        key = str(settings.get(API_KEY) or "").strip() or preset_key.strip()
        if key == "" and access_code != PLACEHOLDER_CODE:
            key = access_code.strip()
        if configured != "":
            address = address_from(configured, "", False, key)
        elif print_host.strip() != "":
            address = address_from(print_host, port, False, key)
        else:
            return None, "no_address"
        if address is None:
            return None, "not_a_farm_address" if configured != "" else "host_not_a_farm_address"
        if address.key == "":
            return None, "no_key"
        return address, None

    def get_agent_info(self):
        return orca.printer_agent.AgentInfo(
            AGENT_ID, AGENT_NAME, VERSION, "Sends sliced plates to a Plastic Barrel farm"
        )

    # ---- host callbacks ------------------------------------------------------------------------

    def _store(self, key: str, fn: object) -> int:
        self.callbacks[key] = fn
        return SUCCESS

    def set_on_ssdp_msg_fn(self, fn):
        return self._store("ssdp", fn)

    def set_on_local_connect_fn(self, fn):
        return self._store("local_connect", fn)

    def set_on_local_message_fn(self, fn):
        return self._store("local_message", fn)

    def set_on_message_fn(self, fn):
        return self._store("message", fn)

    def set_on_user_message_fn(self, fn):
        return self._store("user_message", fn)

    def set_on_printer_connected_fn(self, fn):
        return self._store("printer_connected", fn)

    def set_on_subscribe_failure_fn(self, fn):
        return self._store("subscribe_failure", fn)

    def set_server_callback(self, fn):
        return self._store("server_error", fn)

    def set_queue_on_main_fn(self, fn):
        return self._store("queue_on_main", fn)

    def _emit(self, key: str, *args: object) -> None:
        fn = self.callbacks.get(key)
        if callable(fn):
            fn(*args)

    def _on_main(self, task: Callable[[], object]) -> None:
        queue_on_main = self.callbacks.get("queue_on_main")
        if callable(queue_on_main):
            queue_on_main(task)
        else:
            task()

    def _notify(self, level_name: str, message: str, link: bool = False) -> None:
        ui = orca.host.ui
        level = getattr(ui.NotificationLevel, level_name)
        language = self.language()

        def push() -> None:
            if link and self.address is not None:
                farm = self.address.farm
                ui.push_notification(
                    level,
                    message,
                    hyper_text=text(language, "open_farm"),
                    on_click=lambda: bool(self.open_url(farm)) or True,
                )
            else:
                ui.push_notification(level, message)

        self._on_main(push)

    def language(self) -> str:
        """OrcaSlicer's own language: the plugin's words appear in OrcaSlicer's windows."""
        return self.app_language

    def _read_app_language(self) -> None:
        """Notes OrcaSlicer's language; OrcaSlicer answers this on the UI thread only."""
        try:
            code = str(orca.host.app_info().get("language", ""))
        except Exception:  # noqa: BLE001 - off the UI thread, or a host without the call
            return
        self.app_language = "uk" if code.lower().startswith("uk") else "en"

    # ---- threads -------------------------------------------------------------------------------

    def _ensure_threads(self) -> None:
        """Starts the plugin's threads. Called on the UI thread, where OrcaSlicer can ask the person
        once whether the plugin may start threads; off the UI thread the first attempt is refused.
        Without them every send runs on OrcaSlicer's job thread."""
        with self.lock:
            if self.worker is not None:
                return
            self.stopping.clear()
            try:
                worker = threading.Thread(target=self._run_jobs, name="plastic-barrel-send", daemon=True)
                worker.start()
                self.worker = worker
                beat = threading.Thread(target=self._run_heartbeat, name="plastic-barrel-status", daemon=True)
                beat.start()
                self.heartbeat = beat
            except (PermissionError, RuntimeError):
                pass

    def _run_jobs(self) -> None:
        while not self.stopping.is_set():
            job = self.jobs.get()
            if job is None:
                return
            job()

    def _run_heartbeat(self) -> None:
        while not self.stopping.wait(STATUS_SECONDS):
            if self.connected:
                self._push_status()
            # The settings form saves into the profile only when its window closes, and OrcaSlicer
            # says nothing then: read the settings again on the UI thread.
            queue_on_main = self.callbacks.get("queue_on_main")
            if callable(queue_on_main):
                queue_on_main(lambda: self._discover(force=False))

    def _in_worker(self, work: Callable[[], object]) -> None:
        """Runs `work` on the plugin's thread, or right here without one."""
        if self.worker is not None and self.worker.is_alive():
            self.jobs.put(work)
        else:
            work()

    # ---- discovery and connection --------------------------------------------------------------

    def start_discovery(self, start, sending):
        """OrcaSlicer asks for the agent's devices when it switches to the agent: the one device of
        the printer profile's farm address, or one that says what is missing."""
        if start:
            self._discover(force=True)
        return True

    def on_lifecycle_event(self, event, ctx):
        """Another printer profile, or the same one saved with other settings, may name another
        farm address."""
        events = getattr(orca, "LifecycleEvent", None)
        if events is not None and event in (
            getattr(events, "PresetSelected", None),
            getattr(events, "PresetSaved", None),
        ):
            self._discover(force=False)

    def _discover(self, force: bool) -> None:
        """Announces the device of the farm address in the settings, read here on the UI thread,
        then names it after the farm's answer on the plugin's thread."""
        self._read_app_language()
        address, problem = self.resolve()
        if not force and self.discovered == (address, problem):
            return
        self.discovered = (address, problem)
        dev_id = device_id(address)
        self._ensure_threads()
        if self.dev_id != "" and self.dev_id == dev_id and self.address != address:
            # The connected device now stands for another profile's address: send there.
            self.address, self.address_problem = address, problem
            self.connected = False
            self._in_worker(self._check_connection)
        if address is None:
            self.last_check = text(self.language(), f"device_{problem}")
            self._emit_device(dev_id, dev_id, self.last_check)
            return
        host = urllib.parse.urlsplit(address.base).netloc
        self._emit_device(dev_id, host, f"{AGENT_NAME} ({host})")
        if self.worker is not None and self.worker.is_alive():
            self.jobs.put(lambda: self._name_device(dev_id, host, address))

    def _name_device(self, dev_id: str, host: str, address: Address) -> None:
        """Names the device after the farm's answer. A farm that does not answer is asked again for
        half a minute: OrcaSlicer refuses the first request off its UI thread while it asks the
        person whether the plugin may reach the farm."""
        for delay in (*RETRY_DELAYS[:5], None):
            name, answered = self._device_name(address)
            if self.discovered != (address, None):
                return
            self.last_check = name
            self._emit_device(dev_id, host, name)
            if answered or delay is None or self.stopping.wait(delay):
                return

    def _device_name(self, address: Address) -> tuple[str, bool]:
        """The device's name after asking the farm, the printer profile or what went wrong, and
        whether the farm answered at all."""
        try:
            info = self.make_farm(address).info()
        except FarmError as error:
            if error.status == 404:
                return f"{AGENT_NAME} ({urllib.parse.urlsplit(address.base).netloc})", True
            if error.status == 403:
                return text(self.language(), "device_refused"), True
            return text(self.language(), "device_no_farm"), False
        profile = (info.get("profile") or {}).get("name") if isinstance(info, dict) else None
        return text(self.language(), "device", profile=profile or AGENT_NAME), True

    def _announce(self) -> None:
        """Names the connected device after the farm's printer profile."""
        if self.dev_id == "":
            return
        profile = (self.info or {}).get("profile", {}).get("name") or AGENT_NAME
        self._emit_device(self.dev_id, self.dev_id, text(self.language(), "device", profile=profile))

    def _emit_device(self, dev_id: str, dev_ip: str, name: str) -> None:
        self._emit(
            "ssdp",
            json.dumps(
                {
                    "dev_id": dev_id,
                    "dev_name": name,
                    "dev_ip": dev_ip,
                    # No model: OrcaSlicer matches a device's model against the vendor profile's
                    # model id, which a plugin cannot read, and blocks Send on a mismatch, while an
                    # unknown model only earns a warning.
                    "dev_type": "",
                    "dev_signal": "0",
                    "connect_type": "lan",
                    "bind_state": "free",
                    "sec_link": "secure",
                    "ssdp_version": "v1",
                }
            ),
        )

    def get_user_selected_machine(self):
        return self.selected

    def set_user_selected_machine(self, dev_id):
        self.selected = dev_id
        return SUCCESS

    def connect_printer(self, params):
        """Reads the slicer address from the printer profile and asks the farm about it on the
        plugin's thread; the answer arrives through the connection callback. OrcaSlicer's own host
        and port in `params` lack the address's path, so they are no use here."""
        self.dev_id = params.dev_id
        self.connected = False
        self._read_app_language()
        self.address, self.address_problem = self.resolve(params.password)
        self._ensure_threads()
        self._in_worker(self._check_connection)
        return SUCCESS

    def _check_connection(self) -> None:
        dev_id = self.dev_id
        problem = self.refresh_info()
        if problem is None:
            self.connected = True
            self._emit("local_connect", 0, dev_id, "")
            self._push_status()
            self._announce()
            if self.info is not None and newer(self.info.get("pluginVersion")) and not self.told_newer:
                self.told_newer = True
                version = self.info.get("pluginVersion")
                self._notify(
                    "ImportantNotificationLevel",
                    text(self.language(), "newer_plugin", version=version),
                    link=True,
                )
        else:
            self._emit("local_connect", 1, dev_id, problem)

    def refresh_info(self) -> str | None:
        """Asks the farm for `farm/info`; answers None when the address works, else why not."""
        if self.address is None:
            return text(self.language(), self.address_problem or "not_a_farm_address")
        try:
            self.info = self.make_farm(self.address).info()
            self.old_farm = False
            return None
        except FarmError as error:
            if error.status == 404:
                # A farm older than the plugin: it still takes a plain upload.
                self.info = None
                self.old_farm = True
                return None
            if error.status == 403:
                return text(self.language(), "wrong_key")
            if error.status == 0:
                return text(self.language(), "no_farm", address=self.address.base, reason=error.message)
            return error.message

    def _push_status(self) -> None:
        """The device's state as OrcaSlicer's device model reads it: idle, with storage, so its
        send dialog lets files through."""
        if self.dev_id == "":
            return
        has_storage_normal = 1
        payload = {
            "print": {
                "command": "push_status",
                "msg": 0,
                "support_mqtt_alive": True,
                "gcode_state": "IDLE",
                "mc_print_stage": 0,
                "mc_print_error_code": 0,
                "print_error": 0,
                "sdcard": True,
                "home_flag": has_storage_normal << 8,
                "support_send_to_sd": True,
                "nozzle_temp_range": [100, 370],
                "bed_temp_range": [0, 120],
                "support_bed_leveling": 0,
                "sequence_id": "0",
            }
        }
        self._emit("local_message", self.dev_id, json.dumps(payload))

    def disconnect_printer(self):
        self.connected = False
        return SUCCESS

    def on_unload(self):
        self.stopping.set()
        self.jobs.put(None)

    # ---- jobs ----------------------------------------------------------------------------------

    def start_send_gcode_to_sdcard(self, params, update_fn, cancel_fn, wait_fn):
        if params.project_name == "verify_job":
            return self._verify()
        return self._job(params, False, update_fn, cancel_fn)

    def start_local_print(self, params, update_fn, cancel_fn):
        return self._job(params, True, update_fn, cancel_fn)

    def start_local_print_with_record(self, params, update_fn, cancel_fn, wait_fn):
        return self._job(params, True, update_fn, cancel_fn)

    def start_print(self, params, update_fn, cancel_fn, wait_fn):
        return self._job(params, True, update_fn, cancel_fn)

    def start_sdcard_print(self, params, update_fn, cancel_fn):
        return ERR_NOT_SUPPORTED

    def _verify(self) -> int:
        """OrcaSlicer's connection check: asks the farm and sends nothing."""
        if self.address is None:
            return ERR_CONNECT_FAILED
        done = threading.Event()
        answer: dict[str, str | None] = {}

        def check() -> None:
            answer["problem"] = self.refresh_info()
            done.set()

        self._in_worker(check)
        done.wait()
        return SUCCESS if answer.get("problem") is None else ERR_CONNECT_FAILED

    def _job(self, params, print_: bool, update_fn, cancel_fn) -> int:
        """Sends on the plugin's thread and relays its progress on OrcaSlicer's job thread."""
        events: queue.Queue = queue.Queue()
        stop = threading.Event()
        plate = int(getattr(params, "plate_index", 0) or 0) or 1

        def work() -> None:
            try:
                job = self._job_name(params, plate, stop)
                name = file_name(job, params.filename)
                project = project_name(job, params.filename)
                named = names_project(job)
                events.put(
                    ("done", self._send(params.filename, plate, name, project, named, print_, events, stop))
                )
            except Cancelled:
                events.put(("cancelled", None))
            except FarmError as error:
                events.put(("failed", error))
            except Exception as error:  # noqa: BLE001 - reported to the person, never to OrcaSlicer
                events.put(("failed", FarmError(-1, None, str(error))))

        if update_fn is not None:
            update_fn(STAGE_CREATE, 0, "")
        self._in_worker(work)
        while True:
            try:
                kind, value = events.get(timeout=0.2)
            except queue.Empty:
                if cancel_fn is not None and cancel_fn():
                    stop.set()
                continue
            if kind == "progress":
                message, percent = value
                if update_fn is not None:
                    update_fn(STAGE_UPLOAD, percent, message)
                if cancel_fn is not None and cancel_fn():
                    stop.set()
            elif kind == "done":
                return SUCCESS
            elif kind == "cancelled":
                return ERR_CANCELED
            else:
                if update_fn is not None:
                    update_fn(STAGE_ERROR, ERR_UPLOAD_FAILED, value.message)
                return ERR_UPLOAD_FAILED

    def _send(
        self,
        source: str,
        plate: int,
        name: str,
        project: str,
        named: bool,
        print_: bool,
        events: queue.Queue,
        stop: threading.Event,
    ) -> dict:
        if self.address is None:
            raise FarmError(-1, None, text(self.language(), self.address_problem or "not_a_farm_address"))
        if self.info is None and not self.old_farm:
            problem = self.refresh_info()
            if problem is not None:
                raise FarmError(0, None, problem)
        if self.old_farm and not self.told_old_farm:
            self.told_old_farm = True
            self._notify("WarningNotificationLevel", text(self.language(), "old_farm"))
        farm = self.make_farm(self.address)
        fields = {} if self.old_farm else self._where(farm, source, plate, name, project, named, stop)
        progress = lambda message, percent: events.put(("progress", (message, percent)))  # noqa: E731
        sender = Sender(farm, self.work_dir, sleep=self.sleep, language=self.language())
        sends_project = not self.old_farm and self.info is not None and self.send_project_enabled()
        exported: tuple[str | None, str | None] = (None, None)
        try:
            if sends_project:
                exported = self._export_project(stop)
            result = sender.send(
                source,
                plate,
                name,
                print_,
                None if self.old_farm else self.info,
                progress,
                stop.is_set,
                fields,
            )
            message = outcome_message(self.language(), result, name)
            if message is not None:
                self._notify(
                    "RegularNotificationLevel" if one_off_refusal(result) is None else "WarningNotificationLevel",
                    message,
                    link=result.get("kind") in ("waiting", "one_off"),
                )
            if sends_project:
                self._send_project(sender, exported, result, project, progress, stop)
            return result
        finally:
            if exported[0] is not None:
                try:
                    os.remove(exported[0])
                except FileNotFoundError:
                    pass

    def _job_name(self, params, plate: int, stop: threading.Event) -> str:
        """The job's name, or the one of the project's file when OrcaSlicer lost it."""
        if names_project(params.project_name):
            return params.project_name
        try:
            with zipfile.ZipFile(params.filename) as archive:
                return saved_name(self._project_path(stop), archive, plate) or params.project_name
        except (OSError, zipfile.BadZipFile):
            return params.project_name

    def _project_path(self, stop: threading.Event) -> str:
        """Asks OrcaSlicer's UI thread where the open project is saved; empty when it never was or
        OrcaSlicer does not say."""
        done = threading.Event()
        found: list[str] = []

        def read() -> None:
            try:
                found.append(orca.host.plater().project_path())
            except Exception:  # noqa: BLE001 - the send goes on without a name
                pass
            finally:
                done.set()

        self._on_main(read)
        waited = 0.0
        while not done.wait(0.2) and waited < PROJECT_PATH_SECONDS:
            waited += 0.2
            if stop.is_set():
                raise Cancelled()
        return found[0] if found else ""

    def _export_project(self, stop: threading.Event) -> tuple[str | None, str | None]:
        """Asks OrcaSlicer's UI thread to save a copy of the open project, unsaved changes
        included, and waits for it; answers the copy's path, or None and why not."""
        os.makedirs(self.work_dir, exist_ok=True)
        path = os.path.join(self.work_dir, f"project-{uuid.uuid4().hex}.3mf")
        done = threading.Event()
        outcome: dict[str, str] = {}

        def export() -> None:
            try:
                orca.host.plater().export_3mf_copy(path)
            except Exception as error:  # noqa: BLE001 - reported in the notice, the gcode goes on
                outcome["error"] = str(error) or type(error).__name__
            finally:
                done.set()

        self._on_main(export)
        waited = 0.0
        while not done.wait(0.2):
            waited += 0.2
            if stop.is_set():
                outcome.setdefault("error", text(self.language(), "cancelled"))
                break
            if waited >= EXPORT_SECONDS:
                outcome.setdefault("error", text(self.language(), "export_timed_out"))
                break
        if "error" in outcome or not os.path.isfile(path):
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
            return None, outcome.get("error", "no file")
        return path, None

    def _send_project(
        self,
        sender: Sender,
        exported: tuple[str | None, str | None],
        result: dict,
        project: str,
        progress: Progress,
        stop: threading.Event,
    ) -> None:
        """Sends the project after the gcode to where the gcode went; a failure is told and leaves
        the gcode as it is."""
        route = project_route(result)
        if route is None:
            return
        path, problem = exported
        if path is not None:
            try:
                sender.send_project(
                    path, route, f"{project}.3mf", self.info or {}, progress, stop.is_set
                )
                return
            except FarmError as error:
                if error.code == "project_exists":
                    # The version had a project already: it keeps it.
                    return
                problem = error.message
            except Cancelled:
                problem = text(self.language(), "cancelled")
        self._notify(
            "WarningNotificationLevel", text(self.language(), "project_not_sent", reason=problem)
        )

    def _where(
        self,
        farm: Farm,
        source: str,
        plate: int,
        name: str,
        project: str,
        named: bool,
        stop: threading.Event,
    ) -> dict:
        """The slicer plate the file comes from and, for someone who has a choice besides
        **Decide on the farm**, where the window says it goes: a plate with `files.confirm`,
        **Print once** with `files.upload` on a farm that keeps one-off files. A send that is not
        `named` leaves the slicer plate out and ignores what the farm remembers under the name it
        fell back to. Raises `Cancelled` when the person closes the window."""
        try:
            with zipfile.ZipFile(source) as archive:
                key, objects = slicer_plate(archive, plate)
                filament_g = plate_filament_g(archive, plate)
        except (OSError, zipfile.BadZipFile):
            return {}
        fields: dict = {"slicerPlate": {"projectName": project, "plateKey": key}} if named else {}
        info = self.info or {}
        can_confirm = info.get("canConfirm") is True
        # `canUpload` is missing on a farm from before one-off files.
        can_upload = info.get("canUpload") if isinstance(info.get("canUpload"), bool) else None
        if not can_confirm and can_upload is not True:
            return fields
        body: dict = {"projectName": project, "plateKey": key, "fileName": name, "objects": objects}
        # A farm that keeps one-off files words the printers and a start in the window's language.
        wording = {} if can_upload is None else {"language": self.language()}
        if can_upload is not None and filament_g is not None:
            # The farm warns of a spool with less left than the file needs.
            body["filamentG"] = filament_g
        body.update(wording)
        try:
            lookup = farm.lookup(body)
        except FarmError as error:
            if error.status == 404:
                # A farm without plate links: it keeps deciding as before.
                return fields
            raise
        if not named:
            lookup = {**lookup, "linked": None, "oneOff": None}
        page = window_html(
            self.language(),
            project,
            key,
            lookup,
            can_confirm=can_confirm,
            can_upload=can_upload,
            can_start=info.get("canStart") is True,
            can_remember=named,
        )
        chosen = session_fields(self._ask(page, stop))
        if not named:
            chosen.pop("remember", None)
        return {**fields, **chosen, **wording}

    def _ask(self, page: str, stop: threading.Event) -> dict:
        """Shows the window as a modal OrcaSlicer dialog and waits for its answer; closing it, or
        cancelling the send in OrcaSlicer, raises `Cancelled`."""
        done = threading.Event()
        answer: dict = {}
        windows: list = []
        ui = orca.host.ui

        def submitted(data) -> None:
            if isinstance(data, dict):
                answer.update(data)
            done.set()

        def show() -> None:
            windows.append(
                ui.create_window(
                    page,
                    title=AGENT_NAME,
                    width=520,
                    height=640,
                    on_close=done.set,
                    style=ui.WINDOW_MODAL,
                    on_submit=submitted,
                )
            )

        self._on_main(show)
        while not done.wait(0.2):
            if stop.is_set():
                for window in windows:
                    window.close()
                raise Cancelled()
        if not answer:
            raise Cancelled()
        return answer

    # ---- what a farm has not: commands, binding, certificates ----------------------------------

    def send_message(self, dev_id, json_str, qos, flag):
        return self._answer(dev_id, json_str)

    def send_message_to_printer(self, dev_id, json_str, qos, flag):
        return self._answer(dev_id, json_str)

    def _answer(self, dev_id: str, json_str: str) -> int:
        """Answers what OrcaSlicer asks a device before its send window lets a file go: the
        firmware version and the full state. There is no printer behind the device for the rest."""
        try:
            message = json.loads(json_str)
        except (TypeError, ValueError):
            return ERR_NOT_SUPPORTED
        if not isinstance(message, dict):
            return ERR_NOT_SUPPORTED
        if (message.get("info") or {}).get("command") == "get_version":
            answer = {
                "info": {
                    "command": "get_version",
                    "sequence_id": str(message["info"].get("sequence_id", "0")),
                    "result": "success",
                    "module": [{"name": "ota", "sw_ver": VERSION, "product_name": AGENT_NAME}],
                }
            }
            self._emit("local_message", dev_id, json.dumps(answer))
            return SUCCESS
        if (message.get("pushing") or {}).get("command") == "pushall":
            self._push_status()
            return SUCCESS
        return ERR_NOT_SUPPORTED

    def bind_detect(self, dev_ip, sec_link, detect):
        detect.dev_id = dev_ip
        detect.dev_name = AGENT_NAME
        detect.connect_type = "lan"
        detect.bind_state = "free"
        return SUCCESS

    def check_cert(self):
        return SUCCESS

    def ping_bind(self, ping_code):
        return SUCCESS

    def bind(self, dev_ip, dev_id, dev_model, sec_link, timezone, improved, update_fn):
        return SUCCESS

    def unbind(self, dev_id):
        return SUCCESS

    def request_bind_ticket(self):
        return (SUCCESS, "")


@orca.plugin
class PlasticBarrelPlugin(orca.base):
    def register_capabilities(self):
        # The sends run on the plugin's own thread; asking once at the start spares a refused first
        # send when OrcaSlicer would otherwise ask on a job thread.
        orca.request_permissions(threading=True, fs_read=[orca_temp_folder() + "/*"])
        orca.register_capability(PlasticBarrelAgent)
