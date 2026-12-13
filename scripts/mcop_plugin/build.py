"""Build the portable MCOP plugin from an explicit list of distribution files."""

import hashlib
import json
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]
PLUGIN = ROOT / "plugins" / "mcop"
TRACE = "skills/trace-replay/scripts/"
AUDIT = "skills/evidence-audit/scripts/"
KERNEL = {
    TRACE + "kernel/triad.py": "mcop_package/mcop/triad.py",
    TRACE + "kernel/canonical_encoding.py": "mcop_package/mcop/canonical_encoding.py",
    AUDIT + "kernel/guardian.py": "mcop_package/mcop/guardian.py",
    AUDIT + "kernel/mcop_types.py": "mcop_package/mcop/mcop_types.py",
    "LICENSE": "LICENSE",
    "NOTICE.md": "NOTICE.md",
}
# trailofbits/rfc8785.py v0.1.4. See plugins/mcop/README.md for the upstream commit.
VENDORED = {
    TRACE + "rfc8785/LICENSE": "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594",
    TRACE + "rfc8785/__init__.py": "fa44927afd547caf7547247078bcf28863d1e69caf116d258c532b3f20ffd154",
    TRACE + "rfc8785/_impl.py": "c25bc3a046528482d53bee3487b837f31dd9c05f33e8f13288c7aab320932cec",
}
FILES = sorted([
    "plugin.json", "assets/triad.svg", "PRIVACY.md", "README.md",
    "skills/trace-replay/SKILL.md", TRACE + "trace.py",
    "skills/evidence-audit/SKILL.md", AUDIT + "audit.py",
    *KERNEL, *VENDORED,
])


def package_files():
    files = {}
    for name in FILES:
        path = PLUGIN / name
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f"Missing or linked file: {name}")
        data = path.read_bytes().replace(b"\r\n", b"\n")
        if name in KERNEL and data != (ROOT / KERNEL[name]).read_bytes().replace(b"\r\n", b"\n"):
            raise ValueError(f"Refresh {name} from {KERNEL[name]} and review the version")
        if name in VENDORED and hashlib.sha256(data).hexdigest() != VENDORED[name]:
            raise ValueError(f"Unexpected upstream content: {name}")
        files[name] = data
    manifest = json.loads(files["plugin.json"])
    if manifest["name"] != "mcop" or not re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"]):
        raise ValueError("Invalid MCOP release identity")
    ui = manifest["extensions"]["com.openai"]["interface"]
    for field, limit in (("displayName", 30), ("shortDescription", 30),
                         ("developerName", 80), ("longDescription", 4000)):
        if not 0 < len(ui[field].strip()) <= limit:
            raise ValueError(f"Invalid listing field: {field}")
    prompts = ui["defaultPrompt"]
    if not 1 <= len(prompts) <= 3 or any(not 1 <= len(p) <= 128 for p in prompts):
        raise ValueError("Invalid starter prompts")
    for key in ("logo", "composerIcon"):
        svg = ElementTree.fromstring(files[ui[key].removeprefix("./")])
        if int(svg.get("width")) < 48 or svg.get("width") != svg.get("height"):
            raise ValueError(f"Invalid square SVG for {key}")
    return manifest["version"], files


def build(directory):
    version, files = package_files()
    directory.mkdir(exist_ok=True, parents=True)
    target = directory / f"mcop-{version}.zip"
    with zipfile.ZipFile(target, "w") as archive:
        for name, data in files.items():
            # Stored UTF-8 sources and fixed metadata keep builds independent of zlib and mtime.
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    return target


if __name__ == "__main__":
    output = build(ROOT / "dist")
    print(hashlib.sha256(output.read_bytes()).hexdigest(), output)
