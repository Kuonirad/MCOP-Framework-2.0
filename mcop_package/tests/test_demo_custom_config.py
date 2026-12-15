# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Kevin John Kull (Kuonirad) and KullAILABS MCOP Framework contributors
"""Demo 6 must construct a below-floor grounding threshold without raising.

The Guardian rejects ``min_grounding`` below 0.70 while strict mode is on.
The custom-configuration demo keeps its 0.5 threshold by opting out
explicitly, then solves. This test runs that demo in a subprocess so
``DEMO.py`` path tweaks stay out of the rest of the suite.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path


def test_demo_6_custom_config_runs_below_floor():
    package_root = Path(__file__).resolve().parents[1]
    script = "from DEMO import demo_custom_config\ndemo_custom_config()\n"
    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=package_root,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "DEMO 6: Custom Configuration" in result.stdout
    assert "Guardian strict mode: off" in result.stdout
    assert "strict-mode floor" not in result.stderr
    assert "Error in Custom Configuration demo" not in result.stdout
