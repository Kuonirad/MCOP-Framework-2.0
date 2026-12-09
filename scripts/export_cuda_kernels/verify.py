# SPDX-License-Identifier: Apache-2.0
"""Compare executable ONNX kernels with the JS reference and record the executed provider."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
from time import perf_counter

import numpy as np
import onnxruntime as ort

from export import KERNELS, export


def verify(directory, provider):
    if provider not in ort.get_available_providers():
        raise RuntimeError(f"{provider} unavailable in {ort.get_available_providers()}")
    manifest = export(directory, backend="onnx", fp_variant="fp32", seed=0xC0FFEE)
    records = {}
    for op in KERNELS:
        fixture = json.loads(subprocess.check_output(
            ["node", str(Path(__file__).with_name("fixture.mjs")), op], text=True
        ))
        feeds = {k: np.asarray(v["data"], dtype=v["type"]).reshape(v["dims"])
                 for k, v in fixture["feeds"].items()}
        options = ort.SessionOptions()
        options.enable_profiling = True
        options.profile_file_prefix = str(directory / op)
        if provider == "CUDAExecutionProvider":
            options.add_session_config_entry("session.disable_cpu_ep_fallback", "1")
        path = directory / f"mcop_{op}.onnx"
        session = ort.InferenceSession(str(path), options, providers=[provider])
        session.disable_fallback()
        session.run(None, feeds)
        start = perf_counter()
        for _ in range(10):
            output, = session.run(None, feeds)
        duration = (perf_counter() - start) * 100
        trace = json.loads(Path(session.end_profiling()).read_text())
        providers = {event["args"]["provider"] for event in trace
                     if event.get("cat") == "Node" and event.get("args", {}).get("provider")}
        if providers != {provider}:
            raise RuntimeError(f"{op}: profiler reports {providers}, expected {provider}")
        expected = np.asarray(fixture["expected"], dtype=np.float32)
        np.testing.assert_allclose(output.flatten(), expected, rtol=1e-4, atol=1e-4, equal_nan=False)
        records[op] = {"provider": provider, "mean_ms": duration,
                       "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                       "max_abs_error": float(np.max(np.abs(output.flatten() - expected)))}
    return {"runtime": ort.__version__, "model_root": manifest["merkle"]["root"], "kernels": records}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", choices=["CPUExecutionProvider", "CUDAExecutionProvider"],
                        default="CUDAExecutionProvider")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        print(json.dumps(verify(Path(work), args.provider), indent=2))
