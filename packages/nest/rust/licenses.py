"""Collects the licence texts of the crates inside sparrow.wasm: ``python rust/licenses.py > rust/LICENSES.txt``."""

import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent


def inside(metadata: dict) -> list[dict]:
    """The crates linked into the module: no build scripts, no macros, not this crate."""
    packages = {p["id"]: p for p in metadata["packages"]}
    nodes = {n["id"]: n for n in metadata["resolve"]["nodes"]}
    root = metadata["resolve"]["root"]
    seen, todo = set(), [root]
    while todo:
        current = todo.pop()
        if current in seen or any("proc-macro" in t["kind"] for t in packages[current]["targets"]):
            continue
        seen.add(current)
        todo += [d["pkg"] for d in nodes[current]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]
    return sorted((packages[i] for i in seen - {root}), key=lambda p: (p["name"], p["version"]))


def main() -> None:
    command = ["cargo", "metadata", "--format-version=1", "--locked", "--filter-platform=wasm32-wasip1"]
    metadata = json.loads(subprocess.run(command, cwd=HERE, check=True, capture_output=True, text=True).stdout)
    crates, texts = [], {}
    for package in inside(metadata):
        name = f"{package['name']} {package['version']}"
        folder = Path(package["manifest_path"]).parent
        files = sorted(f for f in folder.iterdir() if f.name.upper().startswith(("LICENSE", "LICENCE", "COPYING")))
        by = ", by " + ", ".join(package["authors"]) if package["authors"] else ""
        by = "" if files else f"{by}; published without a licence file"
        crates.append(f"{name}: {package['license']}, {package['repository']}{by}")
        for file in files:
            texts.setdefault(file.read_text("utf-8").strip(), []).append(f"{name} ({file.name})")

    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    print("sparrow.wasm contains the Rust standard library (MIT OR Apache-2.0, https://github.com/rust-lang/rust)")
    print("and these crates, unchanged:\n")
    print("\n".join(crates))
    for text, owners in texts.items():
        print(f"\n{'=' * 100}\n{chr(10).join(owners)}\n{'=' * 100}\n\n{text}")


if __name__ == "__main__":
    main()
