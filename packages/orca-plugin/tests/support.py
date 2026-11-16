"""What the plugin's tests share: the fake `orca` module on the path, a farm that speaks the
`farm/` routes of one slicer address, and `.gcode.3mf` files of cat toys."""

from __future__ import annotations

import gzip
import json
import os
import random
import sys
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "fake"))
sys.path.insert(0, os.path.dirname(HERE))

import orca  # noqa: E402  (the fake, from tests/fake)
import plastic_barrel_orca as plugin  # noqa: E402

SEGMENT = "WhiskersCatTower"
KEY = "purr-purr-key"

def _moves(seed: int, count: int, note: str) -> bytes:
    """Gcode moves to points no pattern predicts, so the file compresses as a real one does."""
    rng = random.Random(seed)
    return b"".join(
        f"G1 X{rng.uniform(0, 220):.3f} Y{rng.uniform(0, 220):.3f} E{rng.uniform(0, 1):.5f} ; {note}\n".encode()
        for _ in range(count)
    )


HANDLE_GCODE = _moves(1, 4000, "wand handle")
CLIPS_GCODE = _moves(2, 500, "feather clip")


def gcode_3mf(
    path: str,
    plates: dict[int, bytes],
    names: dict[int, str] | None = None,
    objects: dict[int, list[str]] | None = None,
    filament_g: dict[int, list[float]] | None = None,
) -> str:
    """A `.gcode.3mf` with the gcode of each plate, as OrcaSlicer writes one for Send: the plate
    names in `model_settings.config`, the objects of each plate and the grams of each filament it
    uses in `slice_info.config`."""
    names = names or {}
    objects = objects or {}
    filament_g = filament_g or {}

    def escape(value: str) -> str:
        return value.replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;")

    settings = "".join(
        f'  <plate>\n    <metadata key="plater_id" value="{n}"/>\n'
        f'    <metadata key="plater_name" value="{escape(names.get(n, ""))}"/>\n  </plate>\n'
        for n in plates
    )
    info = "".join(
        f'  <plate>\n    <metadata key="index" value="{n}"/>\n'
        + "".join(
            f'    <object identify_id="{i}" name="{escape(name)}" skipped="false"/>\n'
            for i, name in enumerate(objects.get(n, []))
        )
        + "".join(
            f'    <filament id="{i + 1}" type="PLA" color="#FF8800" used_m="1.00" used_g="{grams:.2f}"/>\n'
            for i, grams in enumerate(filament_g.get(n, []))
        )
        + "  </plate>\n"
        for n in plates
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("Metadata/model_settings.config", f"<config>\n{settings}</config>\n")
        archive.writestr("Metadata/slice_info.config", f"<config>\n{info}</config>\n")
        for number, gcode in plates.items():
            archive.writestr(f"Metadata/plate_{number}.gcode", gcode)
    return path


class FakeFarm:
    """A farm behind one slicer address. The knobs make it fail the way a farm or a network does."""

    def __init__(self, part_bytes: int = 4096):
        self.part_bytes = part_bytes
        self.plugin_version = plugin.VERSION
        self.language = "en"
        self.info_status = 200
        self.open_error: tuple[int, dict] | None = None
        self.result = {"kind": "waiting", "uploadId": "4b0d9f0e-cafe-4a7e-9b1e-000000000001"}
        self.fail_finish: dict | None = None
        self.drop_parts: set[int] = set()
        self.processing_polls = 2
        self.requests: list[tuple[str, str]] = []
        self.sessions: dict[str, dict] = {}
        self.plain_uploads: list[dict] = []
        self.can_confirm = False
        # `canUpload` and `canStart` in `farm/info`; None leaves them out, as a farm before one-off
        # files does.
        self.can_upload: bool | None = None
        self.can_start = False
        # What `farm/plate-links/lookup` answers; None makes it a farm without the route (404).
        self.lookup: dict | None = {"linked": None, "proposed": None, "plates": []}
        self.lookups: list[dict] = []
        # What a project session ends with, and an opening refusal for it.
        self.project_result = {"state": "attached", "check": {"state": "matched", "mismatch": False}}
        self.project_open_error: tuple[int, dict] | None = None
        self.lock = threading.Lock()
        self.parts_seen = 0
        self.on_part = None
        farm = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _answer(self, status: int, body: dict) -> None:
                raw = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _body(self) -> bytes:
                return self.rfile.read(int(self.headers.get("Content-Length", "0")))

            def _route(self, method: str) -> None:
                url = urlsplit(self.path)
                farm.requests.append((method, url.path))
                prefix = f"/slicer/{SEGMENT}/"
                if not url.path.startswith(prefix):
                    self._answer(404, {"error": "Not found", "code": "not_found"})
                    return
                if self.headers.get("X-Api-Key") != KEY:
                    self._answer(
                        403, {"error": "Wrong address or key", "code": "invalid_slicer_key"}
                    )
                    return
                farm.handle(self, method, url.path[len(prefix) :], parse_qs(url.query))

            def do_GET(self):
                self._route("GET")

            def do_POST(self):
                self._route("POST")

            def do_PATCH(self):
                self._route("PATCH")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def port(self) -> int:
        return self.server.server_address[1]

    @property
    def print_host(self) -> str:
        return f"http://127.0.0.1:{self.port}/slicer/{SEGMENT}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def view(self, session: dict) -> dict:
        return {
            "id": session["id"],
            "name": session["name"],
            "sizeBytes": session["sizeBytes"],
            "offsetBytes": len(session["bytes"]),
            "partBytes": self.part_bytes,
            "state": session["state"],
            "result": session.get("result"),
            "error": session.get("error"),
            "expiresAt": "2026-11-15T12:00:00.000Z",
        }

    def handle(self, request, method: str, path: str, query: dict) -> None:
        if method == "GET" and path == "farm/info":
            if self.info_status != 200:
                request._answer(self.info_status, {"error": "Not found", "code": "not_found"})
                return
            request._answer(
                200,
                {
                    "pluginVersion": self.plugin_version,
                    "language": self.language,
                    "profile": {"id": "cat-tower", "name": "Cat Tower 0.4"},
                    "canConfirm": self.can_confirm,
                    **(
                        {}
                        if self.can_upload is None
                        else {"canUpload": self.can_upload, "canStart": self.can_start}
                    ),
                    "partSizeBytes": self.part_bytes,
                    "maxPlainBytes": 400 * 1024 * 1024,
                },
            )
            return
        if method == "POST" and path == "farm/plate-links/lookup":
            self.lookups.append(json.loads(request._body()))
            if self.lookup is None:
                request._answer(404, {"error": "Not found", "code": "not_found"})
            else:
                request._answer(200, self.lookup)
            return
        if method == "POST" and path == "api/files/local":
            body = request._body()
            self.plain_uploads.append(
                {"contentType": request.headers.get("Content-Type"), "body": body}
            )
            request._answer(201, {"done": True, "files": {"local": {"name": "x", "origin": "local"}}})
            return
        if method == "POST" and path == "farm/sessions":
            body = json.loads(request._body())
            if self.open_error is not None:
                request._answer(*self.open_error)
                return
            session_id = f"00000000-0000-4000-8000-{len(self.sessions):012d}"
            session = {**body, "id": session_id, "bytes": b"", "state": "receiving", "polls": 0}
            self.sessions[session_id] = session
            request._answer(201, self.view(session))
            return
        parts = path.split("/")
        if (
            method == "POST"
            and len(parts) == 5
            and parts[0] == "farm"
            and parts[1] in ("plate-versions", "uploads")
            and parts[3:] == ["project", "sessions"]
        ):
            body = json.loads(request._body())
            if self.project_open_error is not None:
                request._answer(*self.project_open_error)
                return
            session_id = f"00000000-0000-4000-8000-{len(self.sessions):012d}"
            session = {
                **body,
                "id": session_id,
                "bytes": b"",
                "state": "receiving",
                "polls": 0,
                "project_for": f"{parts[1]}/{parts[2]}",
            }
            self.sessions[session_id] = session
            request._answer(201, self.view(session))
            return
        if len(parts) >= 3 and parts[0] == "farm" and parts[1] == "sessions":
            session = self.sessions.get(parts[2])
            if session is None:
                request._answer(404, {"error": "No such upload session", "code": "upload_session_not_found"})
                return
            if method == "PATCH" and len(parts) == 3:
                self.patch(request, session, int(query["offset"][0]))
                return
            if method == "POST" and parts[3:] == ["finish"]:
                # Fastify refuses a body type it has no parser for, as the real farm does.
                if request.headers.get("Content-Type") not in (None, "application/json"):
                    request._answer(415, {"error": "Unsupported Media Type"})
                    return
                session["state"] = "processing"
                request._answer(202, self.view(session))
                return
            if method == "GET" and len(parts) == 3:
                if session["state"] == "processing":
                    session["polls"] += 1
                    if session["polls"] > self.processing_polls:
                        self.settle(session)
                request._answer(200, self.view(session))
                return
        request._answer(404, {"error": "Not found", "code": "not_found"})

    def patch(self, request, session: dict, offset: int) -> None:
        body = request._body()
        with self.lock:
            self.parts_seen += 1
            number = self.parts_seen
        if self.on_part is not None:
            self.on_part(number)
        if number in self.drop_parts:
            # Half the part arrives, then the connection breaks with no answer.
            session["bytes"] += body[: len(body) // 2]
            request.close_connection = True
            request.connection.shutdown(2)
            return
        if offset != len(session["bytes"]):
            request._answer(
                409,
                {"error": f"The file has come to byte {len(session['bytes'])}", "code": "wrong_offset"},
            )
            return
        session["bytes"] += body
        request._answer(200, self.view(session))

    def settle(self, session: dict) -> None:
        if self.fail_finish is not None:
            session["state"] = "failed"
            session["error"] = self.fail_finish
            return
        session["state"] = "done"
        if "project_for" in session:
            session["result"] = self.project_result
            return
        session["plain"] = gzip.decompress(session["bytes"])
        session["result"] = self.result
