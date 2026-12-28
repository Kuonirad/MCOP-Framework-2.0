"""Run the plugin from a clean ZIP extraction with no site packages."""

import json
import runpy
import subprocess
import sys
import tempfile
import unittest
import zipfile
from itertools import product
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRACE = "skills/trace-replay/scripts/trace.py"
AUDIT = "skills/evidence-audit/scripts/audit.py"
STEPS = [
    {"id": "1", "context": "Build passed", "decision": "Stage it"},
    {"id": "2", "context": "Smoke tests failed", "decision": "Pause the rollout"},
]
EXPECTED = "26facddb5b4ebd225b7e4d3f199d1975f0f575c745d68e748179295bc3a9983d"
SKIP_STEP = dict(STEPS[0], decision="Pause the rollout")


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
        self.assertEqual(result["skipped_steps"], [])
        self.assertTrue(result["external_root_matches"])
        result = self.invoke(TRACE, "verify", "--root", "0" * 64, data=data, code=1)
        self.assertFalse(result["matches"])
        self.assertIsNone(result["first_difference"])

    def test_skip_has_a_verifiable_outcome_and_no_etch_digest(self):
        steps = [SKIP_STEP]
        receipt = self.invoke(TRACE, "record", data={"steps": steps})
        self.assertEqual(receipt["format"], "mcop-trace-v2")
        self.assertEqual(receipt["root"],
                         "43a49dd044350a03b6b240aa92dc88d7db560ef3d30313084215348cb70a799b")
        self.assertEqual(receipt["entries"], [{
            "trace": receipt["root"], "status": "SKIPPED_ETCh", "etch": None,
            "confidence": 0.574285057550892, "normalized_delta": -0.003574712245539606,
            "confidence_floor": 0.0, "reason": "skipped-low-confidence",
        }])
        data = {"steps": steps, "receipt": receipt}
        result = self.invoke(TRACE, "verify", "--root", receipt["root"], data=data)
        self.assertTrue(result["matches"])
        self.assertEqual(result["skipped_steps"], [1])
        self.assertTrue(result["external_root_matches"])
        result = self.invoke(TRACE, "verify", "--root", "0" * 64, data=data, code=1)
        self.assertFalse(result["external_root_matches"])
        self.assertNotIn("skipped_steps", result)

    def test_exactly_at_the_floor_commits(self):
        code = """
import json
from trace import etch_outcome, HolographicEtch
etcher = HolographicEtch(confidence_floor=0.0)
outcome = etch_outcome(etcher, [1.0, 0.0], [0.0, 1.0])
print(json.dumps(outcome))
"""
        raw = subprocess.check_output(
            [sys.executable, "-ESB", "-c", code],
            cwd=self.plugin / Path(TRACE).parent, timeout=15,
        )
        row = json.loads(raw)
        self.assertEqual(row["normalized_delta"], 0.0)
        self.assertEqual(row["status"], "ETCHED")
        self.assertEqual(len(row["etch"]), 64)

    def test_skip_cannot_be_forged_or_silently_repaired(self):
        steps = [STEPS[0], dict(SKIP_STEP, id="2"), dict(STEPS[1], id="3")]
        receipt = self.invoke(TRACE, "record", data={"steps": steps})
        committed, skipped, last = receipt["entries"]
        self.assertEqual([r["status"] for r in receipt["entries"]],
                         ["ETCHED", "SKIPPED_ETCh", "ETCHED"])
        self.assertEqual(len(committed["etch"]), 64)
        self.assertIsNone(committed["reason"])
        for edit in [{"confidence": 0.8}, {"normalized_delta": -0.01},
                     {"trace": "1" * 64}, {k: v for k, v in committed.items() if k != "trace"}]:
            with self.subTest(edit=edit):
                changed = dict(receipt, entries=[committed, {**skipped, **edit}, last])
                result = self.invoke(TRACE, "verify", "--root", receipt["root"],
                                     data={"steps": steps, "receipt": changed}, code=1)
                self.assertEqual(result["first_difference"], 2)
                self.assertTrue(result["external_root_matches"])
        for edit in [{"status": "ETCHED"}, {"status": "SKIPPED_ETCH"}, {"etch": ""},
                     {"etch": committed["etch"]}, {"reason": None}, {"reason": "manual"},
                     {"confidence": True}, {"confidence": float("nan")}, {"confidence": 2},
                     {"normalized_delta": float("-inf")}, {"normalized_delta": 0.0},
                     {"confidence_floor": False}, {"confidence_floor": 0.5}, {"extra": 1}]:
            with self.subTest(edit=edit):
                changed = dict(receipt, entries=[committed, {**skipped, **edit}, last])
                self.invoke(TRACE, "verify", data={"steps": steps, "receipt": changed}, code=2)
        for key in skipped:
            incomplete = skipped.copy()
            del incomplete[key]
            changed = dict(receipt, entries=[committed, incomplete, last])
            self.invoke(TRACE, "verify", data={"steps": steps, "receipt": changed}, code=2)
        for edit in [{"etch": None}, {"etch": ""}, {"reason": "skipped-low-confidence"},
                     {"status": "SKIPPED_ETCh"}, {"normalized_delta": -0.01}]:
            changed = dict(receipt, entries=[{**committed, **edit}, skipped, last])
            self.invoke(TRACE, "verify", data={"steps": steps, "receipt": changed}, code=2)

    def test_replay_original_v1_fixture_without_reinterpreting_empty_digests(self):
        root = "6bf9a211c71b7bb9646b0af2c0c6f18680c6fa959dda8bb1ec416a0718e50272"
        receipt = {"format": "mcop-trace-v1", "protocol": "2.4.0", "root": root,
                   "entries": [
                       {"trace": "c4f90f489d86bf62118b170c9999c218db8132924efab33d337eb0ad81184776",
                        "etch": "6272e3fe73c9b42fd7c7c63e89173caa7792428914dc9dbdd5eaabfb6dd0974c"},
                       {"trace": root,
                        "etch": "f43cb3051425ba8bc288d345fa4544ef3bb55a7d15b5bdcfc403deae31be2ce0"},
                   ]}
        result = self.invoke(TRACE, "verify", "--root", root,
                             data={"steps": STEPS, "receipt": receipt})
        self.assertTrue(result["matches"])
        result = self.invoke(TRACE, "verify", data={"steps": [SKIP_STEP], "receipt": receipt}, code=1)
        self.assertEqual(result["first_difference"], 1)
        old = "4c977df7b9895338b5178069c8edb904151c505f1d86a5d2c357a68dff5f7186"
        broken = dict(receipt, entries=[{"trace": old, "etch": ""}], root=old)
        self.invoke(TRACE, "verify", data={"steps": [SKIP_STEP], "receipt": broken}, code=2)
        for invalid in [dict(receipt, format="mcop-trace-v2"),
                        dict(self.record(), format="mcop-trace-v1")]:
            self.invoke(TRACE, "verify", data={"steps": STEPS, "receipt": invalid}, code=2)

    def test_replay_all_64_cases_in_one_chain(self):
        contexts = ["Build passed", "Smoke tests failed", "Missing chapter", "Conflicting evidence",
                    "Update requested", "No source supplied", "Release candidate", "Manual review"]
        decisions = ["Stage it", "Pause the rollout", "Check the file", "Hold for review",
                     "Ask for evidence", "Reject the change", "Verify the receipt", "Retry later"]
        steps = [{"id": str(i), "context": c, "decision": d}
                 for i, (c, d) in enumerate(product(contexts, decisions), 1)]
        receipt = self.invoke(TRACE, "record", data={"steps": steps})
        statuses = [r["status"] for r in receipt["entries"]]
        self.assertEqual(statuses.count("ETCHED"), 31)
        self.assertEqual(statuses.count("SKIPPED_ETCh"), 33)
        result = self.invoke(TRACE, "verify", "--root", receipt["root"],
                             data={"steps": steps, "receipt": receipt})
        self.assertTrue(result["matches"])
        self.assertEqual(result["skipped_steps"],
                         [i for i, status in enumerate(statuses, 1) if status == "SKIPPED_ETCh"])
        changed = [steps[0], dict(steps[1], decision="Stage it"), *steps[2:]]
        result = self.invoke(TRACE, "verify", "--root", receipt["root"],
                             data={"steps": changed, "receipt": receipt}, code=1)
        self.assertEqual(result["first_difference"], 2)
        self.assertFalse(result["external_root_matches"])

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
