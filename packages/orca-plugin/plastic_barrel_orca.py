# /// script
# requires-python = ">=3.12"
#
# [tool.orcaslicer.plugin]
# name = "plastic-barrel"
# description = "Sends sliced plates to a plastic-barrel farm through your slicer address, compressed and in parts."
# author = "plastic-barrel"
# version = "1.0.0"
# type = "printer-connection"
#
# [tool.plastic-barrel]
# license = "AGPL-3.0-only"
# checked-with-orcaslicer = "2.5.1"
# ///
"""A printer agent for OrcaSlicer 2.5 that sends a plate's gcode to a plastic-barrel farm.

The printer profile keeps the address and key of the person's slicer address
(``https://farm.example/slicer/<segment>``). Send and Print take the plate's gcode out of the
``.gcode.3mf`` OrcaSlicer hands over, gzip it and send it in parts through an upload session of the
farm, then report what became of it. A farm without these routes gets the plain gcode in one request,
as a slicer without the plugin sends it.

Only Python's standard library is used, so OrcaSlicer installs the file with no network.

Copyright the plastic-barrel contributors. Licensed under the GNU Affero General Public License,
version 3 only (AGPL-3.0-only).
"""

from __future__ import annotations

import gzip
import json
import os
import queue
import shutil
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
import zipfile
from dataclasses import dataclass
from typing import Callable

import orca

VERSION = "1.0.0"
AGENT_ID = "plastic-barrel"
AGENT_NAME = "plastic-barrel"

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
CHUNK_BYTES = 1024 * 1024

STRINGS: dict[str, dict[str, str]] = {
    "en": {
        "compressing": "Compressing",
        "sending": "Sending to the farm {percent} %",
        "reading": "Reading the file on the farm",
        "waiting": "Waiting on the farm: {name}",
        "version_added": "{plate}: version {number}",
        "already": "This is version {number} of {plate} already",
        "open_farm": "Open the farm",
        "newer_plugin": (
            "The farm has a newer plastic-barrel plugin ({version}). "
            "Download it from the slicer address dialog."
        ),
        "old_farm": "This farm is older than the plugin: files go uncompressed and in one request.",
        "device": "{profile} on the farm",
        "no_farm": "The farm does not answer at {address}: {reason}",
        "wrong_key": "The farm refused the address or the key. Check them in the printer settings.",
        "not_a_farm_address": (
            "The printer's host is not a farm slicer address. "
            "Copy the address from the farm's slicer address dialog."
        ),
        "no_plate_gcode": "The sliced file has no gcode for plate {plate}.",
        "too_many_failures": "The farm stopped answering while the file was on its way: {reason}",
    },
    "uk": {
        "compressing": "Стискання",
        "sending": "Надсилання на ферму {percent} %",
        "reading": "Ферма читає файл",
        "waiting": "Чекає на фермі: {name}",
        "version_added": "{plate}: версія {number}",
        "already": "Це вже версія {number} плити «{plate}»",
        "open_farm": "Відкрити ферму",
        "newer_plugin": (
            "Ферма має новішу версію плагіна plastic-barrel ({version}). "
            "Завантажте її у вікні адреси для слайсера."
        ),
        "old_farm": "Ця ферма старша за плагін: файли йдуть нестиснутими й одним запитом.",
        "device": "{profile} на фермі",
        "no_farm": "Ферма не відповідає за адресою {address}: {reason}",
        "wrong_key": "Ферма не прийняла адресу або ключ. Перевірте їх у налаштуваннях принтера.",
        "not_a_farm_address": (
            "Адреса принтера не є адресою ферми для слайсера. "
            "Скопіюйте адресу з вікна адреси для слайсера на фермі."
        ),
        "no_plate_gcode": "У нарізаному файлі немає G-коду для плити {plate}.",
        "too_many_failures": "Ферма перестала відповідати, поки йшов файл: {reason}",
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


Opener = Callable[..., object]


class Farm:
    """The farm's routes under a slicer address."""

    def __init__(self, address: Address, timeout: float = 60.0, opener: Opener | None = None):
        self.address = address
        self.timeout = timeout
        self._open = opener or urllib.request.urlopen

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
        request = urllib.request.Request(
            self.address.url(path), data=body, headers=headers, method=method
        )
        try:
            with self._open(request, timeout=self.timeout) as response:  # type: ignore[attr-defined]
                raw = response.read()
        except urllib.error.HTTPError as error:
            raise farm_error(error.code, error.read()) from None
        except (urllib.error.URLError, OSError, TimeoutError) as error:
            reason = getattr(error, "reason", error)
            raise FarmError(0, None, str(reason)) from None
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


def file_name(project_name: str, source_path: str) -> str:
    """The name the farm gets: the job's name ending in ``.gcode``, as a plain Send names it."""
    name = project_name.strip() or os.path.basename(source_path)
    for suffix in (".3mf", ".gcode"):
        if name.lower().endswith(suffix):
            name = name[: -len(suffix)]
    name = "".join("_" if ord(c) < 0x20 or c in '"#;*/\\' else c for c in name)
    name = name.lstrip(". ")[:240]
    return (name or "print") + ".gcode"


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
    ):
        self.farm = farm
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
    ) -> dict:
        """Sends the plate's gcode and answers what the farm made of it: the session's ``result``,
        or ``{"kind": "plain"}`` for a farm without sessions (``info`` None)."""
        language = (info or {}).get("language", "en")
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
                temp, plain_size, name, print_, info, language, progress, cancelled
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
    ) -> dict:
        size = os.path.getsize(temp)
        opened = self.farm.open_session(
            {
                "name": name,
                "sizeBytes": size,
                "plainSizeBytes": plain_size,
                "encoding": "gzip",
                "print": print_,
            }
        )
        session_id = opened["id"]
        part_bytes = int(opened.get("partBytes") or info.get("partSizeBytes") or 8 * 1024 * 1024)
        offset = int(opened.get("offsetBytes", 0))
        failures = 0
        with open(temp, "rb") as packed:
            while offset < size:
                if cancelled():
                    raise Cancelled()
                progress(text(language, "sending", percent=offset * 100 // size), offset * 100 // size)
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
        progress(text(language, "sending", percent=100), 100)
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
        return text(
            language, "version_added", plate=result.get("plateName", ""), number=result.get("versionNumber", "")
        )
    if kind == "already":
        return text(
            language, "already", plate=result.get("plateName", ""), number=result.get("versionNumber", "")
        )
    return None


def newer(farm_version: object, own: str = VERSION) -> bool:
    """Whether the farm serves a newer plugin than this one."""

    def parts(version: str) -> tuple[int, ...]:
        try:
            return tuple(int(p) for p in version.split("."))
        except ValueError:
            return ()

    return isinstance(farm_version, str) and parts(farm_version) > parts(own)


def preset_print_host() -> tuple[str, str, str]:
    """The print host, port and key of the printer profile being edited, read from OrcaSlicer:
    OrcaSlicer drops the path of the host before it calls the agent."""
    try:
        bundle = orca.host.preset_bundle()
    except Exception:  # noqa: BLE001 - no GUI yet, or the API changed
        return "", "", ""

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

    return value("print_host"), value("printhost_port"), value("printhost_apikey")


class PlasticBarrelAgent(orca.printer_agent.PrinterAgentBase):
    """The printer agent: one device, the farm behind the printer profile's slicer address."""

    def __init__(self) -> None:
        super().__init__()
        self.callbacks: dict[str, object] = {}
        self.selected = ""
        self.dev_id = ""
        self.address: Address | None = None
        self.address_problem: str | None = None
        self.info: dict | None = None
        self.old_farm = False
        self.connected = False
        self.told_newer = False
        self.told_old_farm = False
        self.lock = threading.Lock()
        self.jobs: queue.Queue = queue.Queue()
        self.worker: threading.Thread | None = None
        self.heartbeat: threading.Thread | None = None
        self.stopping = threading.Event()
        self.work_dir = os.path.join(
            os.path.dirname(os.path.abspath(__file__)), "plastic-barrel-outgoing"
        )
        self.read_print_host: Callable[[], tuple[str, str, str]] = preset_print_host
        self.make_farm: Callable[[Address], Farm] = Farm
        self.sleep: Callable[[float], None] = time.sleep
        self.open_url: Callable[[str], object] = webbrowser.open

    # ---- identity ------------------------------------------------------------------------------

    def get_name(self) -> str:
        return AGENT_NAME

    def get_agent_info(self):
        return orca.printer_agent.AgentInfo(
            AGENT_ID, AGENT_NAME, VERSION, "Sends sliced plates to a plastic-barrel farm"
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
        return (self.info or {}).get("language", "en")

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

    def _in_worker(self, work: Callable[[], object]) -> None:
        """Runs `work` on the plugin's thread, or right here without one."""
        if self.worker is not None and self.worker.is_alive():
            self.jobs.put(work)
        else:
            work()

    # ---- discovery and connection --------------------------------------------------------------

    def start_discovery(self, start, sending):
        if start:
            self._announce()
        return True

    def _announce(self) -> None:
        if self.dev_id == "":
            return
        profile = (self.info or {}).get("profile", {}).get("name") or AGENT_NAME
        self._emit(
            "ssdp",
            json.dumps(
                {
                    "dev_id": self.dev_id,
                    "dev_name": text(self.language(), "device", profile=profile),
                    "dev_ip": self.dev_id,
                    "dev_type": AGENT_NAME,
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
        plugin's thread; the answer arrives through the connection callback."""
        self.dev_id = params.dev_id
        self.connected = False
        print_host, port, key = self.read_print_host()
        key = key or params.password
        self.address = address_from(print_host or params.host, port or params.port, params.use_ssl, key)
        self.address_problem = None if self.address is not None else "not_a_farm_address"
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
            return text(self.language(), "not_a_farm_address")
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
        name = file_name(params.project_name, params.filename)
        plate = int(getattr(params, "plate_index", 0) or 0) or 1

        def work() -> None:
            try:
                events.put(("done", self._send(params.filename, plate, name, print_, events, stop)))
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

    def _send(self, source: str, plate: int, name: str, print_: bool, events: queue.Queue, stop: threading.Event) -> dict:
        if self.address is None:
            raise FarmError(-1, None, text(self.language(), "not_a_farm_address"))
        if self.info is None and not self.old_farm:
            problem = self.refresh_info()
            if problem is not None:
                raise FarmError(0, None, problem)
        if self.old_farm and not self.told_old_farm:
            self.told_old_farm = True
            self._notify("WarningNotificationLevel", text(self.language(), "old_farm"))
        sender = Sender(self.make_farm(self.address), self.work_dir, sleep=self.sleep)
        result = sender.send(
            source,
            plate,
            name,
            print_,
            None if self.old_farm else self.info,
            lambda message, percent: events.put(("progress", (message, percent))),
            stop.is_set,
        )
        message = outcome_message(self.language(), result, name)
        if message is not None:
            self._notify("RegularNotificationLevel", message, link=result.get("kind") == "waiting")
        return result

    # ---- what a farm has not: commands, binding, certificates ----------------------------------

    def send_message(self, dev_id, json_str, qos, flag):
        return ERR_NOT_SUPPORTED

    def send_message_to_printer(self, dev_id, json_str, qos, flag):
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
        orca.request_permissions(threading=True)
        orca.register_capability(PlasticBarrelAgent)
