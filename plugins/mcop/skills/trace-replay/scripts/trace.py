"""Record or verify a bounded, ordered decision log. No persistent state."""

import argparse
import json
import math
import re
import sys

from kernel.triad import (
    TRIAD_PROTOCOL_VERSION,
    HolographicEtch,
    NovaNeoEncoder,
    StigmergyV5,
    _normalized_delta,
)

LEGACY_FORMAT = "mcop-trace-v1"
FORMAT = "mcop-trace-v2"
ETCHED = "ETCHED"
SKIPPED = "SKIPPED_ETCh"
SKIP_REASON = "skipped-low-confidence"
CONFIDENCE_FLOOR = 0.0
MAX_STEPS = 256
MAX_BYTES = 1024 * 1024


def unique_keys(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


def is_digest(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def is_number(value):
    return type(value) is int or (type(value) is float and math.isfinite(value))


def validate_outcome(outcome):
    """Apply the same v2 contract to newly computed and supplied outcomes."""
    if set(outcome) != {
        "status", "etch", "confidence", "normalized_delta", "confidence_floor", "reason"
    }:
        raise ValueError("Invalid Etch outcome fields")
    score = outcome["confidence"]
    delta = outcome["normalized_delta"]
    floor = outcome["confidence_floor"]
    if not is_number(score) or not 0 <= score <= 1:
        raise ValueError("Invalid Etch confidence")
    if not is_number(delta) or not is_number(floor) or floor != CONFIDENCE_FLOOR:
        raise ValueError("Invalid Etch delta or floor")
    if delta < floor:
        if (
            outcome["status"] != SKIPPED
            or outcome["etch"] is not None
            or outcome["reason"] != SKIP_REASON
        ):
            raise ValueError("Expected a skipped Etch with a reason and no digest")
    elif (
        outcome["status"] != ETCHED
        or not is_digest(outcome["etch"])
        or outcome["reason"] is not None
    ):
        raise ValueError("Expected a committed Etch with a digest and no skip reason")


def etch_outcome(etcher, context, decision):
    # Score before applying the Etch. Committing changes the recency component.
    confidence = etcher.score_confidence(context, decision)
    record = etcher.apply_etch(context, decision)
    if not confidence.accepted and record.hash != "":
        raise ValueError("Etch and confidence decisions disagree")
    outcome = {
        "status": ETCHED if confidence.accepted else SKIPPED,
        "etch": record.hash if confidence.accepted else None,
        "confidence": confidence.score,
        # The kernel uses zero for the uncommitted weight of a skipped write.
        "normalized_delta": _normalized_delta(context, decision),
        "confidence_floor": etcher.confidence_floor,
        "reason": record.note,
    }
    validate_outcome(outcome)
    return outcome


def record(steps):
    return _replay(steps, FORMAT)


def _replay(steps, receipt_format):
    if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_STEPS:
        raise ValueError("Expected 1 to 256 steps")
    encoder = NovaNeoEncoder(dimensions=32, normalize=True)
    memory = StigmergyV5(max_traces=MAX_STEPS, adaptive_threshold=False)
    etcher = HolographicEtch(confidence_floor=CONFIDENCE_FLOOR, max_etches=MAX_STEPS)
    ids = set()
    rows = []
    for i, step in enumerate(steps, 1):
        if not isinstance(step, dict) or set(step) != {"id", "context", "decision"}:
            raise ValueError(f"Step {i} requires exactly id, context and decision")
        for key, limit in (("id", 128), ("context", 8192), ("decision", 8192)):
            value = step[key]
            if not isinstance(value, str) or not value.strip() or len(value) > limit:
                raise ValueError(f"Step {i} needs nonblank {key} up to {limit} characters")
            value.encode("utf-8")  # Reject lone surrogates before encoding.
        if step["id"] in ids:
            raise ValueError(f"Duplicate id at step {i}")
        ids.add(step["id"])
        context = encoder.encode(step["context"])
        decision = encoder.encode(step["decision"])
        if receipt_format == LEGACY_FORMAT:
            # Verification only. Reconstruct the original v1 metadata exactly.
            outcome = {"etch": etcher.apply_etch(context, decision).hash}
        else:
            outcome = etch_outcome(etcher, context, decision)
        trace = memory.record_trace(
            context, decision,
            {"format": receipt_format, "protocol": TRIAD_PROTOCOL_VERSION, **outcome},
            trace_id=step["id"],
        )
        rows.append({"trace": trace.hash, **outcome})
    return {
        "format": receipt_format, "protocol": TRIAD_PROTOCOL_VERSION,
        "entries": rows, "root": memory.get_merkle_root(),
    }


def verify(steps, receipt, expected_root):
    if not isinstance(receipt, dict) or set(receipt) != {"format", "protocol", "entries", "root"}:
        raise ValueError("Expected a complete MCOP receipt")
    receipt_format = receipt["format"]
    if receipt_format not in (FORMAT, LEGACY_FORMAT) or receipt["protocol"] != TRIAD_PROTOCOL_VERSION:
        raise ValueError("Unsupported receipt format or protocol")
    entries = receipt["entries"]
    if (
        not is_digest(receipt["root"])
        or not isinstance(entries, list)
        or not 1 <= len(entries) <= MAX_STEPS
    ):
        raise ValueError("Invalid receipt root or entry count")
    for row in entries:
        if not isinstance(row, dict) or not is_digest(row.get("trace")):
            raise ValueError("Invalid trace digest")
        if receipt_format == LEGACY_FORMAT:
            if set(row) != {"trace", "etch"} or not is_digest(row["etch"]):
                raise ValueError("Invalid v1 Etch digest. A new v2 recording has a different root.")
        else:
            validate_outcome({k: v for k, v in row.items() if k != "trace"})
    if expected_root is not None and not is_digest(expected_root):
        raise ValueError("Expected root must be a lowercase SHA-256 digest")

    actual = _replay(steps, receipt_format)
    first = next((i for i, (a, b) in enumerate(zip(actual["entries"], entries), 1) if a != b), None)
    if first is None and len(steps) != len(entries):
        first = min(len(steps), len(entries)) + 1
    root_ok = actual["root"] == receipt["root"]
    anchor_ok = actual["root"] == expected_root if expected_root else None
    result = {
        "matches": first is None and root_ok and anchor_ok is not False,
        "first_difference": first,
        "step_count": len(steps),
        "receipt_count": len(entries),
        "computed_root": actual["root"],
        "receipt_root_matches": root_ok,
        "external_root_matches": anchor_ok,
    }
    if result["matches"] and receipt_format == FORMAT:
        result["skipped_steps"] = [
            i for i, row in enumerate(actual["entries"], 1) if row["status"] == SKIPPED
        ]
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["record", "verify"])
    parser.add_argument("--root", help="independently saved root for verification")
    args = parser.parse_args()
    if args.action == "record" and args.root is not None:
        parser.error("--root requires verify")
    # Leave room for the receipt when replaying a maximum-size log.
    limit = MAX_BYTES if args.action == "record" else 2 * MAX_BYTES
    data = sys.stdin.buffer.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Input too large")
    doc = json.loads(data.decode("utf-8"), object_pairs_hook=unique_keys)
    keys = {"steps"} if args.action == "record" else {"steps", "receipt"}
    if not isinstance(doc, dict) or set(doc) != keys:
        raise ValueError("Expected only " + " and ".join(sorted(keys)))
    if args.action == "record":
        print(json.dumps(record(doc["steps"]), separators=(",", ":")))
        return 0
    result = verify(doc["steps"], doc["receipt"], args.root)
    print(json.dumps(result))
    return 0 if result["matches"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        print("Invalid UTF-8 JSON", file=sys.stderr)
        sys.exit(2)
    except ValueError as exc:
        print(exc, file=sys.stderr)
        sys.exit(2)
