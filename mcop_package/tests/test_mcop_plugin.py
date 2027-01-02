"""Run the plugin from a clean ZIP extraction with no site packages."""

import json
import runpy
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRACE = "skills/trace-replay/scripts/trace.py"
AUDIT = "skills/evidence-audit/scripts/audit.py"
STEPS = [
    {"id": "1", "context": "Build passed", "decision": "Stage it"},
    {"id": "2", "context": "Smoke tests failed", "decision": "Pause the rollout"},
]
EXPECTED = "6bf9a211c71b7bb9646b0af2c0c6f18680c6fa959dda8bb1ec416a0718e50272"


class PluginTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.directory = Path(tmp.name)
        cls.plugin = cls.directory / "plugin"
        build = runpy.run_path(str(ROOT / "scripts/mcop_plugin/build.py"))["build"]
        cls.archive = build(cls.directory)
        cls.rebuild = build(cls.directory / "second")
        with zipfile.ZipFile(cls.archive) as archive:
            archive.extractall(cls.plugin)

    def invoke(self, *args, data, code=0):
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        result = subprocess.run(
            [sys.executable, "-ESB", *args], cwd=self.plugin, input=raw,
            capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, code, result.stderr)
        if code == 2:
            self.assertFalse(result.stdout)
            self.assertNotIn(b"Traceback", result.stderr)
            return
        self.assertFalse(result.stderr)
        return json.loads(result.stdout)

    def test_reproducible_distribution(self):
        self.assertEqual(self.archive.read_bytes(), self.rebuild.read_bytes())
        with zipfile.ZipFile(self.archive) as archive:
            self.assertIsNone(archive.testzip())
            names = archive.namelist()
            self.assertEqual(len(set(names)), len(names))
            self.assertEqual([n for n in names if n.endswith("plugin.json")], ["plugin.json"])
            self.assertFalse(any("__pycache__" in n or ".." in n.split("/") for n in names))
        manifest = json.loads((self.plugin / "plugin.json").read_bytes())
        catalog = json.loads((ROOT / ".agents/plugins/marketplace.json").read_bytes())
        entry = next(p for p in catalog["plugins"] if p["name"] == manifest["name"])
        self.assertEqual(entry["source"]["path"], "./plugins/mcop")
        for skill in ("trace-replay", "evidence-audit"):
            md = (self.plugin / "skills" / skill / "SKILL.md").read_text(encoding="utf-8")
            self.assertTrue(md.startswith(f"---\nname: {skill}\ndescription: "))
            self.assertIn("\n---\n", md)

    def test_bundled_kernel_matches_flagship_fixture(self):
        raw = subprocess.check_output(
            [sys.executable, "-ESB", "-m", "kernel.triad", "crystalline entropy",
             "--dimensions", "64", "--normalize"],
            cwd=self.plugin / Path(TRACE).parent, timeout=15,
        )
        data = json.loads(raw)
        self.assertEqual(data["triad_protocol_version"], "2.4.0")
        self.assertEqual(data["tensor_sha256"],
                         "7da1b986757f0b617250ac0421daef95417f985c47e590e3ea331132accb9211")
        self.assertEqual(data["stigmergy"]["trace_hash"],
                         "59dcb6b926488e097e22283b8c3b00611afdcbc6249b561192dead8bc63f8a6f")
        self.assertEqual(data["holographic_etch"]["hash"],
                         "ece78ce9de018a7721c759e665326f1b855bdb1430c2958928186812fc0891fb")

    def record(self):
        return self.invoke(TRACE, "record", data={"steps": STEPS})

    def test_deterministic_receipt_and_external_anchor(self):
        receipt = self.record()
        self.assertEqual(receipt, self.record())
        self.assertEqual(receipt["root"], EXPECTED)
        self.assertNotIn("Build passed", json.dumps(receipt))
        data = {"steps": STEPS, "receipt": receipt}
        result = self.invoke(TRACE, "verify", "--root", EXPECTED, data=data)
        self.assertTrue(result["matches"])
        self.assertTrue(result["external_root_matches"])
        result = self.invoke(TRACE, "verify", "--root", "0" * 64, data=data, code=1)
        self.assertFalse(result["matches"])
        self.assertIsNone(result["first_difference"])

    def test_rejected_etch_round_trips_and_replays_its_score(self):
        steps = [STEPS[0], {"id": "x", "context": "a", "decision": "b"}, STEPS[1]]
        receipt = self.invoke(TRACE, "record", data={"steps": steps})
        self.assertEqual(receipt["entries"][0], self.record()["entries"][0])
        row = receipt["entries"][1]
        self.assertEqual(row["etch"], "")
        skipped = row["skipped_etch"]
        self.assertEqual(skipped["status"], "SKIPPED_ETCh")
        self.assertEqual(skipped["reason"], "skipped-low-confidence")
        self.assertEqual(skipped["confidence_floor"], 0.0)
        self.assertAlmostEqual(skipped["delta_weight"], -0.0006733256456813669)
        self.assertAlmostEqual(skipped["confidence_score"], 0.5748653348708637)
        data = {"steps": steps, "receipt": receipt}
        result = self.invoke(TRACE, "verify", "--root", receipt["root"], data=data)
        self.assertTrue(result["matches"])
        skipped["confidence_score"] = 0.5
        mismatch = self.invoke(TRACE, "verify", data=data, code=1)
        self.assertFalse(mismatch["matches"])
        self.assertEqual(mismatch["first_difference"], 2)

    def test_rejected_etch_requires_complete_consistent_evidence(self):
        steps = [{"id": "x", "context": "a", "decision": "b"}]
        receipt = self.invoke(TRACE, "record", data={"steps": steps})
        # Rejection evidence is sealed in the trace, not just displayed beside it.
        self.assertEqual(receipt["root"],
                         "a192caeaa5908affc321f294d29e816525c7a233a012cb6070e81d3d4bcbec81")
        row = receipt["entries"][0]
        evidence = row["skipped_etch"]
        for bad in [
            {"trace": row["trace"], "etch": ""},
            dict(row, etch="0" * 64),
            dict(row, skipped_etch={}),
            *[dict(row, skipped_etch={**evidence, **patch}) for patch in (
                {"confidence_floor": False}, {"confidence_score": True},
                {"confidence_score": float("nan")}, {"confidence_score": 2},
                {"delta_weight": float("-inf")}, {"delta_weight": 0},
                {"reason": "other"}, {"status": "committed"}, {"extra": 1},
            )],
        ]:
            with self.subTest(row=bad):
                self.invoke(TRACE, "verify", code=2,
                            data={"steps": steps, "receipt": dict(receipt, entries=[bad])})

    def test_modified_reordered_missing_or_added_step(self):
        receipt = self.record()
        for steps, index in [
            ([STEPS[0], dict(STEPS[1], decision="Roll back")], 2),
            ([dict(STEPS[0], context="Build passed "), STEPS[1]], 1),
            ([dict(STEPS[0], id="3"), STEPS[1]], 1),
            (STEPS[::-1], 1), (STEPS[:1], 2), (STEPS + [dict(STEPS[0], id="3")], 3),
        ]:
            result = self.invoke(TRACE, "verify", data={"steps": steps, "receipt": receipt}, code=1)
            self.assertEqual(result["first_difference"], index)
            self.assertFalse(result["matches"])

    def test_tampered_receipt(self):
        receipt = self.record()
        receipt["entries"][0]["etch"] = "0" * 64
        result = self.invoke(TRACE, "verify", data={"steps": STEPS, "receipt": receipt}, code=1)
        self.assertEqual(result["first_difference"], 1)
        self.assertTrue(result["receipt_root_matches"])
        receipt = dict(self.record(), root="0" * 64)
        result = self.invoke(TRACE, "verify", data={"steps": STEPS, "receipt": receipt}, code=1)
        self.assertIsNone(result["first_difference"])
        self.assertFalse(result["receipt_root_matches"])

    def test_malformed_trace(self):
        for data in [b'{"steps":[],"steps":[]}', b'\xff', b" " * (1024 * 1024 + 1),
                     {"steps": []}, {"steps": STEPS * 2}, {"steps": [dict(STEPS[0], extra=1)]},
                     {"steps": [dict(STEPS[0], context="\ud800")]}]:
            self.invoke(TRACE, "record", data=data, code=2)
        self.invoke(TRACE, "verify", data={"steps": STEPS}, code=2)
        receipt = dict(self.record(), protocol="unknown")
        self.invoke(TRACE, "verify", data={"steps": STEPS, "receipt": receipt}, code=2)

    def test_guardian_thresholds(self):
        cases = [[], [0.49], [0.5], [0.6], [0.7], [0.8, 1]]
        data = [{"claim": "C", "evidence": [
            {"source": str(i), "stance": "supports", "weight": w}
            for i, w in enumerate(weights)]} for weights in cases]
        rows = self.invoke(AUDIT, data=data)
        self.assertEqual([r["guardian"]["status"] for r in rows],
                         ["REQUIRES_HUMAN_REVIEW"] * 2 + ["CONTESTED"] * 2 + ["RATIFIED"] * 2)
        self.assertEqual(rows[-1]["guardian"]["grounding_index"], 0.9)
        self.assertEqual([r["hold_for_review"] for r in rows], [True] * 4 + [False] * 2)

    def test_conflicts_and_incomplete_support(self):
        support = {"source": "test", "stance": "supports", "weight": 0.8}
        rows = self.invoke(AUDIT, data=[
            {"claim": "Ready", "evidence": [support, {"source": "prod", "stance": "contradicts"}]},
            {"claim": "Ready", "evidence": [support, {"source": "log", "stance": "supports"}]},
        ])
        self.assertTrue(all(r["hold_for_review"] for r in rows))
        self.assertEqual(rows[0]["guardian"]["status"], "RATIFIED")
        self.assertEqual(rows[0]["contradiction_positions"], [2])
        self.assertIsNone(rows[1]["guardian"])
        self.assertEqual(rows[1]["unweighted_positions"], [2])

    def test_invalid_or_duplicate_evidence(self):
        support = {"source": "report", "stance": "supports", "weight": 0.75}
        for evidence in [[support, dict(support, source=" Report ")],
                         [dict(support, stance="contradicts")],
                         *[[dict(support, weight=w)] for w in (True, -1, 1.1, "0.7", float("nan"))]]:
            self.invoke(AUDIT, data=[{"claim": "C", "evidence": evidence}], code=2)


if __name__ == "__main__":
    unittest.main()
