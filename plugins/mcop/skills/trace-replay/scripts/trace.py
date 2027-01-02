"""Record or verify a bounded, ordered decision log. No persistent state."""

import argparse
import json
import re
import sys

from kernel.triad import (
    TRIAD_PROTOCOL_VERSION,
    HolographicEtch,
    NovaNeoEncoder,
    StigmergyV5,
)

FORMAT = "mcop-trace-v1"
MAX_STEPS = 256
MAX_BYTES = 1024 * 1024


def unique_keys(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


def record(steps):
    if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_STEPS:
        raise ValueError("Expected 1 to 256 steps")
    encoder = NovaNeoEncoder(dimensions=32, normalize=True)
    memory = StigmergyV5(max_traces=MAX_STEPS, adaptive_threshold=False)
    etcher = HolographicEtch(confidence_floor=0.0, max_etches=MAX_STEPS)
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
        etch = etcher.apply_etch(context, decision)
        # Bind rejection evidence to the trace without changing committed receipts.
        decision_fields = {"etch": etch.hash}
        if etch.status == "SKIPPED_ETCh":
            decision_fields["skipped_etch"] = {
                "status": etch.status,
                "reason": etch.reason,
                "delta_weight": etch.delta_weight,
                "confidence_score": etch.confidence_score,
                "confidence_floor": etch.confidence_floor,
            }
        trace = memory.record_trace(
            context, decision,
            {"format": FORMAT, "protocol": TRIAD_PROTOCOL_VERSION, **decision_fields},
            trace_id=step["id"],
        )
        rows.append({"trace": trace.hash, **decision_fields})
    return {
        "format": FORMAT, "protocol": TRIAD_PROTOCOL_VERSION,
        "entries": rows, "root": memory.get_merkle_root(),
    }


def is_digest(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def valid_entry(row):
    if not isinstance(row, dict) or not is_digest(row.get("trace")):
        return False
    if is_digest(row.get("etch")):
        return set(row) == {"trace", "etch"}
    if set(row) != {"trace", "etch", "skipped_etch"} or row["etch"] != "":
        return False
    skip = row["skipped_etch"]
    if not isinstance(skip, dict) or set(skip) != {
        "status", "reason", "delta_weight", "confidence_score", "confidence_floor",
    }:
        return False
    # Booleans compare equal to 0 and 1 in Python. Check types before replay.
    # Both vectors are normalized, so the signed mean product is bounded.
    return (
        skip["status"] == "SKIPPED_ETCh"
        and skip["reason"] == "skipped-low-confidence"
        and all(type(skip[key]) in (int, float)
                for key in ("delta_weight", "confidence_score", "confidence_floor"))
        and skip["confidence_floor"] == 0.0
        and -1 <= skip["delta_weight"] < skip["confidence_floor"]
        and 0 <= skip["confidence_score"] <= 1
    )


def verify(steps, receipt, expected_root):
    actual = record(steps)
    if not isinstance(receipt, dict) or receipt.keys() != actual.keys():
        raise ValueError("Expected a complete MCOP receipt")
    if receipt["format"] != FORMAT or receipt["protocol"] != TRIAD_PROTOCOL_VERSION:
        raise ValueError("Unsupported receipt format or protocol")
    entries = receipt["entries"]
    if (
        not is_digest(receipt["root"])
        or not isinstance(entries, list)
        or not 1 <= len(entries) <= MAX_STEPS
    ):
        raise ValueError("Invalid receipt root or entry count")
    for row in entries:
        if not valid_entry(row):
            raise ValueError("Invalid trace digest or Etch decision")
    if expected_root is not None and not is_digest(expected_root):
        raise ValueError("Expected root must be a lowercase SHA-256 digest")

    first = next((i for i, (a, b) in enumerate(zip(actual["entries"], entries), 1) if a != b), None)
    if first is None and len(steps) != len(entries):
        first = min(len(steps), len(entries)) + 1
    root_ok = actual["root"] == receipt["root"]
    anchor_ok = actual["root"] == expected_root if expected_root else None
    return {
        "matches": first is None and root_ok and anchor_ok is not False,
        "first_difference": first,
        "step_count": len(steps),
        "receipt_count": len(entries),
        "computed_root": actual["root"],
        "receipt_root_matches": root_ok,
        "external_root_matches": anchor_ok,
    }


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
