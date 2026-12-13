"""Verify the connected release independently of a network or signed-in host."""

import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from hosted_build import build_reference, export_marketplace


class HostedReleaseTest(unittest.TestCase):
    def test_marketplace_matches_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = build_reference(Path(tmp))
            root = export_marketplace(path)
            index = root / ".agents/plugins/marketplace.json"
            entry = json.loads(index.read_text("utf-8"))["plugins"][0]
            self.assertEqual(entry["name"], "mcop-reference")
            plugin = root / entry["source"]["path"]
            with zipfile.ZipFile(path) as archive:
                for name in archive.namelist():
                    self.assertEqual((plugin / name).read_bytes(), archive.read(name))
            with self.assertRaises(FileExistsError):
                export_marketplace(path)

    def test_release(self):
        with tempfile.TemporaryDirectory() as tmp:
            a = build_reference(Path(tmp) / "first")
            b = build_reference(Path(tmp) / "second")
            self.assertEqual(a.read_bytes(), b.read_bytes())
            with zipfile.ZipFile(a) as archive:
                self.assertIsNone(archive.testzip())
                manifest = json.loads(archive.read("plugin.json"))
                self.assertEqual(manifest["name"], "mcop-reference")
                self.assertEqual(a.name, f"mcop-reference-{manifest['version']}.zip")
                servers = json.loads(archive.read("mcp.json"))["mcpServers"]
                self.assertEqual(list(servers), ["mcop-reference"])
                mcp = servers["mcop-reference"]
                self.assertEqual(mcp["type"], "streamable-http")
                self.assertEqual(mcp["url"], "https://mcop-reference.vercel.app/mcp")
                self.assertEqual(mcp["extensions"]["com.openai"]["auth"], {"type": "none"})
                self.assertFalse(mcp.get("headers"))
                skills = {f for f in archive.namelist() if f.endswith("/SKILL.md")}
                self.assertEqual(skills, {f"skills/{n}/SKILL.md" for n in
                                         ("reference-check", "trace-replay", "evidence-audit")})
                self.assertFalse(any("challenge" in name or "vectors.json" in name
                                     for name in archive.namelist()))
                ui = manifest["extensions"]["com.openai"]["interface"]
                self.assertEqual(ui["websiteURL"] + "/mcp", mcp["url"])
                self.assertIn(ui["privacyPolicyURL"], archive.read("README.md").decode())


if __name__ == "__main__":
    unittest.main()
