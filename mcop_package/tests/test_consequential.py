"""Regression tests for the embedding floor, evidence origin and action boundary."""

from dataclasses import replace

import httpx
import pytest

from mcop import Evidence, Hypothesis, MCOPEngine, Problem, ReasoningChain, Solution
from mcop.adapters import ActionPolicy, AdapterRequest, BaseMCOPAdapter, EtchLedger, ReceiptCustodian
from mcop.base import CausalMode, CompositionalMode, SelectiveMode, StructuralMode
from mcop.evidence_retrieval import InMemoryEvidenceRetriever
from mcop.guardian import GuardianMetaReasoner
from mcop.helpers import calculate_solution_quality, create_evidence_from_dict
from mcop.index import GroundingCalculator
from mcop.mcop_types import MCOPContext
from mcop.reasoning_receipts import verify_receipt
from mcop.triad import HolographicEtch, nova_neo_encode
from mcop.xi_infinity import HiddenConstraintMode


@pytest.mark.parametrize("dimension", [2, 8, 64, 768, 1536])
def test_unit_floor_and_legacy_receipt(dimension):
    etch = HolographicEtch()
    vector = nova_neo_encode("a lunar traverse", dimension, normalize=True)
    assert etch.score_confidence(vector, vector).accepted
    assert etch.apply_etch(vector, vector).delta_weight == pytest.approx(1 / dimension)
    assert EtchLedger(confidence_floor=0.65).apply_etch(vector, vector).hash
    a = [1.0] + [0.0] * (dimension - 1)
    for x in (-1, 0, 0.649, 0.65, 0.651):
        b = [x, (1 - x*x)**0.5] + [0.0] * (dimension - 2)
        assert etch.score_confidence(a, b).accepted == (x >= 0.65)
        assert bool(etch.apply_etch(a, b).hash) == (x >= 0.65)


def test_raw_and_degenerate_vectors():
    assert HolographicEtch().apply_etch([0.6, 0.6], [0.6, 0.6]).hash == ""
    assert HolographicEtch().apply_etch([2, 2], [1, 1]).delta_weight == 2
    for a, b in [([], []), ([1], [0]), ([1], [1, 0]), ([1], [float("nan")])]:
        etch = HolographicEtch(confidence_floor=0)
        assert not etch.score_confidence(a, b).accepted
        assert not etch.apply_etch(a, b).hash


def support():
    return Evidence(origin="independent", source="test log", weight=0.85,
                    content="build passed", evidence_type="verified_fact")


def generated():
    return Evidence(origin="synthetic", source="model", weight=1, content="build",
                    evidence_type="verified_fact", metadata={
                        "pattern_match": True, "step_validated": True, "supports_hidden_angle": True,
                    })


@pytest.mark.parametrize("mode", [CausalMode, CompositionalMode, SelectiveMode, StructuralMode,
                                   HiddenConstraintMode])
def test_generated_items_never_increase_confidence_or_grounding(mode):
    context = MCOPContext(problem=Problem(description="audit"))
    model = mode()
    before = Hypothesis(content="build")
    mixed = Hypothesis(content="build")
    model.refine_hypothesis(before, [support()], context)
    model.refine_hypothesis(mixed, [generated(), support(), generated()], context)
    assert model.evaluate_hypothesis(before, context) == model.evaluate_hypothesis(mixed, context)
    assert mixed.grounding_index == before.grounding_index == 0.85
    assert GroundingCalculator().calculate_hypothesis_grounding(mixed) == 0.85
    assert GuardianMetaReasoner().check_hypothesis(mixed).evidence_count == 1
    assert len(mixed.evidence) == 3


def test_fallback_and_cached_scores_cannot_create_support():
    solution = MCOPEngine().solve(Problem(description="audit"))
    assert solution.audit_evidence and not solution.evidence_chain
    assert solution.grounding_index == 0
    assert solution.metadata["guardian"]["last_verdict"]["requires_human_review"]
    h = Hypothesis(grounding_index=1, evidence=[
        generated(), Evidence(source="unspecified", weight=1),
        replace(support(), source="internal_analysis"), replace(support(), metadata={"synthetic": True}),
    ])
    chain = ReasoningChain(is_complete=True, total_grounding=1, hypotheses=[h])
    assert GroundingCalculator().calculate_chain_grounding(chain) == 0
    assert GuardianMetaReasoner().check_chain(chain).requires_human_review
    solution = Solution(grounding_index=1, evidence_chain=h.evidence)
    assert calculate_solution_quality(solution)["grounding_score"] == 0
    items = solution.to_dict()["audit_evidence"]
    assert len(items) == 4
    assert not any(create_evidence_from_dict(e).is_independent for e in items)


def test_rank_before_top_k_preserves_origin_ids_and_zero_weight():
    record = replace(support(), weight=0)
    retrieved = InMemoryEvidenceRetriever([generated(), record]).retrieve("build", top_k=1)
    assert retrieved[0].evidence.id == record.id
    assert retrieved[0].evidence.weight == 0
    assert retrieved[0].evidence.is_independent


class Platform(BaseMCOPAdapter):
    def _call_platform(self, dispatch, request):
        return request.payload["target"]


def fixture():
    calls, store = [], {}
    solution = Solution(grounding_index=0.85, evidence_chain=[support(), generated()])

    def retain(key, receipt):
        calls.append("retain")
        if key in store:
            return False
        store[key] = receipt
        return True

    policy = ActionPolicy(
        review=lambda digest, action: (calls.append("review") or ("op1", solution)),
        escalate=lambda digest, status: calls.append("escalate"),
        retain=retain,
        read_root=lambda key: calls.append("read") or store[key]["root"],
        authorize=lambda key, digest, root: calls.append("authorize") or (
            store[key]["claim"]["actionDigest"] == digest and store[key]["root"] == root
        ),
    )
    return calls, store, solution, policy


def request():
    return AdapterRequest(prompt="stage", payload={"target": "staging"},
                          metadata={"consequential": False, "approved": True})


def test_authorization_order_receipt_replay_and_direct_call():
    calls, store, _, policy = fixture()
    adapter = Platform(action_policy=policy)
    response = adapter.generate(request())
    assert response.result == "staging"
    assert calls == ["review", "retain", "read", "authorize"]
    assert verify_receipt(response.action_receipt).valid
    assert response.action_receipt.root == store["op1"]["root"] != response.merkle_root
    assert store["op1"]["claim"]["evidenceCount"] == 1
    with pytest.raises(PermissionError, match="rejected"):
        adapter.generate(request())
    with pytest.raises(PermissionError, match="generate"):
        adapter.call_platform(adapter.prepare(request()), request())
    assert calls.count("authorize") == 1


@pytest.mark.parametrize("issue", ["contested", "synthetic", "upstream", "dropped", "error"])
def test_guardian_holds_precede_authorization(issue):
    calls, _, solution, policy = fixture()
    if issue == "contested":
        solution.grounding_index = 0.6
    elif issue == "synthetic":
        solution.evidence_chain = [generated()]
    elif issue == "upstream":
        solution.metadata["guardian"] = {"last_verdict": {"status": "CONTESTED"}}
    elif issue == "dropped":
        solution.metadata["guardian"] = {"chain_summary": {"chains_requiring_human_review": 1}}
    else:
        solution.reasoning_chains.append(ReasoningChain(metadata={"errors": ["error"]}))
    with pytest.raises(PermissionError, match="Guardian"):
        Platform(action_policy=policy).generate(request())
    assert calls == ["review", "escalate"]


@pytest.mark.parametrize("bad", [None, "", "f"*64])
def test_missing_or_wrong_anchor_blocks_dispatch(bad):
    calls, _, _, policy = fixture()
    policy = replace(policy, read_root=lambda key: bad)
    with pytest.raises(PermissionError, match="root"):
        Platform(action_policy=policy).generate(request())
    assert calls == ["review", "retain"]


def test_mode_and_authority_fail_closed(monkeypatch):
    _, _, _, policy = fixture()
    with pytest.raises(PermissionError, match="authorization"):
        Platform(action_policy=replace(policy, authorize=lambda *_: False)).generate(request())
    adapter = Platform()
    monkeypatch.setenv("MCOP_CONSEQUENTIAL", "1")
    with pytest.raises(ValueError, match="policy"):
        Platform()
    with pytest.raises(PermissionError, match="policy"):
        adapter.generate(request())


def test_https_custodian(monkeypatch):
    calls, store, _, policy = fixture()
    Platform(action_policy=policy).generate(request())
    with pytest.raises(ValueError):
        ReceiptCustodian("http://invalid.example", "token")
    custodian = ReceiptCustodian("https://custodian.example/receipts", "token")

    def put(url, **kwargs):
        assert kwargs["headers"]["If-None-Match"] == "*"
        assert not kwargs["follow_redirects"]
        return httpx.Response(412)

    monkeypatch.setattr(httpx, "put", put)
    monkeypatch.setattr(httpx, "get", lambda *a, **k: httpx.Response(200, json=store["op1"]))
    assert not custodian.retain("op1", store["op1"])
    assert custodian.read_root("op1") == store["op1"]["root"]
    with pytest.raises(PermissionError):
        custodian.read_root("op2")


def test_human_veto_stops_before_review():
    from mcop.adapters import HumanFeedback, HumanVetoError

    calls, _, _, policy = fixture()
    vetoed = replace(request(), human_feedback=HumanFeedback(veto=True))
    with pytest.raises(HumanVetoError):
        Platform(action_policy=policy).generate(vetoed)
    assert calls == []


def test_retained_root_survives_local_replacement_and_binds_the_action():
    calls, store, _, policy = fixture()
    first = Platform(action_policy=policy).generate(request()).action_receipt
    other_request = replace(request(), payload={"target": "production"})
    _, _, _, other_policy = fixture()
    second = Platform(action_policy=other_policy).generate(other_request).action_receipt
    assert verify_receipt(second).valid and first.root != second.root
    with pytest.raises(PermissionError, match="root"):
        Platform(action_policy=replace(other_policy, retain=lambda *_: True,
                                      read_root=lambda _: store["op1"]["root"])).generate(other_request)
