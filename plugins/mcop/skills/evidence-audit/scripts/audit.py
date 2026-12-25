"""Check supplied evidence with MCOP Guardian. No retrieval or file I/O."""

import json
import sys

from kernel.guardian import GuardianMetaReasoner
from kernel.mcop_types import Evidence, Hypothesis

MAX_BYTES = 1024 * 1024


def unique_keys(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return obj


def label(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"Expected a nonblank string of at most {limit} characters")
    value.encode("utf-8")
    return value


def check(guardian, item, index):
    if not isinstance(item, dict) or set(item) != {"claim", "evidence"}:
        raise ValueError(f"Item {index} requires exactly claim and evidence")
    claim = Hypothesis(id=str(index), content=label(item["claim"], 8192))
    evidence = item["evidence"]
    if not isinstance(evidence, list) or len(evidence) > 64:
        raise ValueError(f"Item {index} requires a list of up to 64 sources")
    seen = set()
    conflicts = []
    unweighted = []
    excluded = []
    for pos, entry in enumerate(evidence, 1):
        if not isinstance(entry, dict) or entry.keys() - {"source", "stance", "weight", "origin"}:
            raise ValueError(f"Invalid evidence at item {index}, position {pos}")
        source = label(entry.get("source"), 512).strip().casefold()
        if source in seen:
            raise ValueError(f"Duplicate source at item {index}, position {pos}")
        seen.add(source)
        if entry.get("stance") == "contradicts":
            if "weight" in entry:
                raise ValueError("Contradictions are flagged separately and take no weight")
            conflicts.append(pos)
        elif entry.get("stance") == "supports":
            origin = entry.get("origin", "unverified")
            if origin not in ("unverified", "independent", "synthetic"):
                raise ValueError("Invalid evidence origin")
            item = Evidence(id=str(pos), source=source, origin=origin)
            if not item.is_independent:
                excluded.append(pos)
            if "weight" not in entry and not item.is_independent:
                continue
            if "weight" not in entry:
                unweighted.append(pos)
                continue
            weight = entry["weight"]
            if type(weight) not in (int, float) or not 0 <= weight <= 1:
                raise ValueError("Use a numeric support weight from 0 to 1")
            item.weight = weight
            claim.add_evidence(item)
        else:
            raise ValueError("Expected a stance of supports or contradicts")

    # Never select just the weighted subset of a partially rated source list.
    verdict = None if unweighted else guardian.check_hypothesis(claim)
    return {
        "claim_number": index,
        "guardian": verdict.to_dict() if verdict else None,
        "unweighted_positions": unweighted,
        "excluded_positions": excluded,
        "contradiction_positions": conflicts,
        "hold_for_review": bool(conflicts) or verdict is None or not verdict.passed,
    }


def main():
    data = sys.stdin.buffer.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Input too large")
    items = json.loads(data.decode("utf-8"), object_pairs_hook=unique_keys)
    if not isinstance(items, list) or not 1 <= len(items) <= 128:
        raise ValueError("Expected a list of 1 to 128 claims")
    guardian = GuardianMetaReasoner()
    print(json.dumps([check(guardian, item, i) for i, item in enumerate(items, 1)]))


if __name__ == "__main__":
    try:
        main()
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        print("Invalid UTF-8 JSON", file=sys.stderr)
        sys.exit(2)
    except ValueError as exc:
        print(exc, file=sys.stderr)
        sys.exit(2)
