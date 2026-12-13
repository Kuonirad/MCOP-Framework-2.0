"""Build the cloud-connected variant from the same verified local kernels."""

import hashlib
import json
import zipfile
from pathlib import Path

from build import ROOT, package_files


def build_reference(directory):
    _, files = package_files()
    del files["PRIVACY.md"]  # The offline notice does not cover the hosted service.
    hosted = ROOT / "services" / "mcop-reference" / "plugin"
    for name in ("README.md", "plugin.json", "mcp.json", "skills/reference-check/SKILL.md"):
        files[name] = (hosted / name).read_bytes().replace(b"\r\n", b"\n")
    manifest = json.loads(files["plugin.json"])
    config = manifest["extensions"]["com.openai"]
    server = json.loads(files["mcp.json"])["mcpServers"]["mcop-reference"]
    if server["url"] != config["interface"]["websiteURL"] + "/mcp":
        raise ValueError("Check reference service origin")
    cases = config["review"]["test_cases"]
    if len(cases["positive"]) != 5 or len(cases["negative"]) != 3:
        raise ValueError("Review cases incomplete")
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"mcop-reference-{manifest['version']}.zip"
    with zipfile.ZipFile(target, "w") as out:
        for name, data in sorted(files.items()):
            item = zipfile.ZipInfo(name)
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            out.writestr(item, data)
    return target


def export_marketplace(path):
    """Make an isolated Codex marketplace from the same release archive."""
    root = path.parent / (path.stem + "-marketplace")
    # Only unpack a freshly built archive into a new path. Never merge old files.
    if root.exists():
        raise FileExistsError(f"Use a clean output directory or move {root} first")
    with zipfile.ZipFile(path) as archive:
        archive.extractall(root / "plugins" / "mcop-reference")
    catalog = json.loads((ROOT / ".agents/plugins/marketplace.json").read_text("utf-8"))
    plugin = next(p for p in catalog["plugins"] if p["name"] == "mcop")
    catalog["name"] = "kullailabs-reference"
    catalog["plugins"] = [plugin]
    plugin["name"] = "mcop-reference"
    plugin["source"] = {"source": "local", "path": "./plugins/mcop-reference"}
    index = root / ".agents/plugins/marketplace.json"
    index.parent.mkdir(parents=True)
    index.write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    return root


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--marketplace", action="store_true",
                        help="Also export the release for local Codex installation")
    args = parser.parse_args()
    path = build_reference(ROOT / "dist")
    print(hashlib.sha256(path.read_bytes()).hexdigest(), path)
    if args.marketplace:
        print(export_marketplace(path))
