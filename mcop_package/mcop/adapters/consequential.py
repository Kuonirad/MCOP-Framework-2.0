"""Fail-closed action checks for adapters deployed with an independent custodian."""

from __future__ import annotations

import os
from copy import deepcopy
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Callable

from ..canonical_encoding import canonical_digest
from ..guardian import GuardianConfig, GuardianMetaReasoner, GuardianStatus
from ..mcop_types import Solution
from ..reasoning_receipts import (
    ReasoningReceipt, ReasoningSession, is_hex_sha256, receipt_matches_anchor, verify_receipt,
)

if TYPE_CHECKING:
    from .base_adapter import AdapterRequest, PreparedDispatch


@dataclass(frozen=True)
class ActionPolicy:
    """Host callbacks only. Retain must reject reuse of an existing action ID."""

    review: Callable[[str, dict], tuple[str, Solution]]
    escalate: Callable[[str, GuardianStatus], None]
    retain: Callable[[str, dict], bool]
    read_root: Callable[[str], str]
    authorize: Callable[[str, str, str], bool]
    min_grounding: float = 0.70


def consequential_mode() -> bool:
    flag = os.getenv("MCOP_CONSEQUENTIAL", "0")
    if flag not in ("0", "1", "false", "true"):
        raise ValueError("Invalid MCOP_CONSEQUENTIAL setting")
    return flag in ("1", "true")


def authorize_dispatch(
    policy: ActionPolicy, platform: str, request: AdapterRequest, dispatch: PreparedDispatch
) -> ReasoningReceipt:
    if not is_hex_sha256(dispatch.etch_hash) or not is_hex_sha256(dispatch.trace.hash):
        raise PermissionError("Missing committed Etch or trace")

    def action() -> dict:
        return {"platform": platform, "request": asdict(request), "dispatch": asdict(dispatch)}

    snapshot = action()
    action_digest = canonical_digest(snapshot)
    action_id, solution = policy.review(action_digest, snapshot)
    guardian = GuardianMetaReasoner(GuardianConfig(
        min_grounding=policy.min_grounding, record_in_metadata=False
    ))
    previous = solution.metadata.get("guardian", {})
    upstream = previous.get("last_verdict", {})
    statuses = previous.get("chain_summary", {}).get("chain_status_counts", {})
    verdict = guardian.check_solution(solution)
    unresolved = (
        ("last_verdict" in previous and (
            upstream.get("status") != "RATIFIED" or upstream.get("requires_human_review")
        ))
        or any(count for status, count in statuses.items() if status != "RATIFIED")
        or any(
            not guardian.check_chain(chain).passed
            or chain.metadata.get("guardian", {}).get("status", "RATIFIED") != "RATIFIED"
            for chain in solution.reasoning_chains
        )
    )
    if not verdict.passed or verdict.requires_human_review or unresolved:
        status = GuardianStatus.REQUIRES_HUMAN_REVIEW if unresolved else verdict.status
        policy.escalate(action_digest, status)
        raise PermissionError("Guardian escalation required before authorization")
    if not isinstance(action_id, str) or not action_id.strip():
        raise PermissionError("Missing action ID")
    session = ReasoningSession()
    index = session.add_claim({
        "kind": "mcop-action/v1", "actionId": action_id, "actionDigest": action_digest,
        "platform": platform, "etchHash": dispatch.etch_hash, "traceHash": dispatch.trace.hash,
        "evidenceDigest": canonical_digest([e.audit_record() for e in solution.independent_evidence]),
        "auditDigest": canonical_digest([e.audit_record() for e in solution.excluded_evidence]),
        "grounding": verdict.grounding_index, "evidenceCount": verdict.evidence_count,
        "threshold": verdict.threshold, "guardian": verdict.status.name.lower(),
        "upstreamStatus": "ratified",
    })
    receipt = session.receipt_for(index)
    if policy.retain(action_id, deepcopy(receipt.to_json())) is not True:
        raise PermissionError("Custodian rejected action receipt")
    anchor = policy.read_root(action_id)
    if not verify_receipt(receipt).valid or not receipt_matches_anchor(receipt, anchor):
        raise PermissionError("Independent action root unavailable or mismatched")
    if policy.authorize(action_id, action_digest, receipt.root) is not True:
        raise PermissionError("Action authorization denied")
    if canonical_digest(action()) != action_digest:
        raise PermissionError("Action changed during review")
    return receipt
