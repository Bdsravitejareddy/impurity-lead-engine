from datetime import datetime, timedelta, timezone

from impurity_leads.models import Signal
from impurity_leads.score import score_signals, urgency_bonus


def make_signal(weight: int, days_old: int = 0) -> Signal:
    now = datetime.now(timezone.utc)
    return Signal(
        company_name="Example Pharma",
        molecule_name="Drug X",
        source_type="job",
        signal_type="impurity_characterization",
        source_url=f"https://example.com/{weight}/{days_old}",
        evidence_text="impurity characterization",
        event_date=now - timedelta(days=days_old),
        discovered_at=now,
        base_weight=weight,
        confidence=1.0,
        fingerprint=f"{weight}-{days_old}",
    )


def test_historical_positive_signal_retains_technical_weight():
    assert score_signals([make_signal(35, 3650)]) == 35


def test_urgency_bonus_is_applied_once_from_newest_event():
    assert urgency_bonus(datetime.now(timezone.utc) - timedelta(days=30)) == 15
    assert urgency_bonus(datetime.now(timezone.utc) - timedelta(days=200)) == 8
    assert urgency_bonus(datetime.now(timezone.utc) - timedelta(days=500)) == 3
    assert urgency_bonus(datetime.now(timezone.utc) - timedelta(days=800)) == 0
    assert urgency_bonus(None) == 0


def test_score_uses_single_newest_event_urgency_bonus():
    now = datetime.now(timezone.utc)
    signals = [make_signal(35, 500), make_signal(18, 30)]
    # 35 + 18/2 for a repeated type, plus one urgency bonus of 15.
    assert score_signals(signals, now=now) == 59


def test_vendor_exclusion_zeroes_score():
    assert score_signals([make_signal(70)], is_vendor=True) == 0


def test_unknown_date_has_no_urgency_bonus():
    signal = make_signal(35)
    signal.event_date = None
    assert score_signals([signal], now=datetime.now(timezone.utc)) == 35


def test_duplicate_source_family_does_not_add_diversity():
    signals = [make_signal(35), make_signal(18)]
    signals[1].source_type = "job"
    assert score_signals(signals, now=datetime.now(timezone.utc)) == 59


def test_threshold_boundaries_remain_review_high_hot():
    now = datetime.now(timezone.utc)
    assert score_signals([make_signal(50, 800)], now=now) == 50
    assert score_signals([make_signal(65, 800)], now=now) == 65
    assert score_signals([make_signal(80, 800)], now=now) == 80


def _typed(signal_type: str, weight: int, days_old: int = 0) -> Signal:
    signal = make_signal(weight, days_old)
    signal.signal_type = signal_type
    signal.fingerprint = f"{signal_type}-{weight}-{days_old}-{id(signal)}"
    return signal


def test_volume_of_context_records_cannot_reach_hot():
    from impurity_leads.aggregate import _priority

    filings = [_typed("regulatory_application", 22) for _ in range(5)]
    for signal in filings:
        signal.event_date = None
    score = score_signals(filings)
    assert score == 35
    assert _priority(score, {"regulatory_application"}) is None


def test_hot_and_high_require_impurity_evidence():
    from impurity_leads.aggregate import _priority

    assert _priority(85, {"phase_iii", "regulatory_application"}) == "REVIEW"
    assert _priority(85, {"phase_iii", "impurity_characterization"}) == "HOT"
    assert _priority(70, {"method_validation"}) == "REVIEW"
    assert _priority(70, {"degradation_product"}) == "HIGH"


def test_aggregation_groups_display_variants_of_one_pair():
    from impurity_leads.aggregate import aggregate_candidates

    first = _typed("impurity_characterization", 38)
    second = _typed("reference_standard", 60)
    first.company_name, first.molecule_name = "Lupin", "Tofacitinib"
    second.company_name, second.molecule_name = "Lupin Inc", "tofacitinib"
    candidates = aggregate_candidates([first, second])
    assert len(candidates) == 1
    assert candidates[0]["score"] == min(100, 38 + 60 + 15)


def test_old_context_records_decay_but_impurity_evidence_does_not():
    now = datetime.now(timezone.utc)
    recent = _typed("regulatory_application", 22, days_old=100)
    old = _typed("regulatory_application", 22, days_old=3000)
    assert score_signals([recent], now=now) == 22 + 15
    assert score_signals([old], now=now) == round(22 * 0.25)
    assert score_signals([_typed("degradation_product", 35, days_old=3000)], now=now) == 35


def test_generic_filers_rank_above_originators_with_the_same_evidence():
    from impurity_leads.score import buyer_fit, is_originator, score_with_fit
    evidence = [make_signal(40, 30)]
    anda = make_signal(20, 30).model_copy(update={"source_record_id": "ANDA212345", "fingerprint": "anda"})
    assert buyer_fit("Lupin Ltd", [*evidence, anda]) == (10, "generic (ANDA) filer")
    assert buyer_fit("AstraZeneca Pharmaceuticals", evidence)[0] == -15
    assert buyer_fit("Example Pharma", evidence) == (0, None)
    assert score_with_fit("Lupin Ltd", [*evidence, anda]) > score_with_fit("AstraZeneca AB", [*evidence, anda.model_copy(update={"source_record_id": "NDA208558"})])
    # Generic arms of big groups are buyers, not originators.
    assert not is_originator("Sandoz Inc") and is_originator("Novartis Pharma AG")
    assert score_with_fit("AstraZeneca", []) == 0


def test_hot_needs_evidence_from_the_last_two_years():
    from datetime import datetime, timezone
    from impurity_leads.aggregate import aggregate_candidates, _priority
    from impurity_leads.models import Signal
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)

    def recall(year, fp):
        return Signal(company_name="Teva", molecule_name="Oxaliplatin", source_type="recall", signal_type="impurity_recall",
                      source_url=f"https://fda/{fp}", evidence_text="Recall: failed impurity specifications", event_date=datetime(year, 1, 1, tzinfo=timezone.utc),
                      discovered_at=now, base_weight=60, confidence=1.0, fingerprint=fp)
    assert _priority(95, {"impurity_recall"}, recent=False) == "HIGH"
    old = aggregate_candidates([recall(2009, "a"), recall(2011, "b")], now=now)[0]
    assert old["priority"] == "HIGH" and old["score"] >= 80
    fresh = aggregate_candidates([recall(2009, "a"), recall(2026, "c")], now=now)[0]
    assert fresh["priority"] == "HOT"
    undated_filing = Signal(company_name="Teva", molecule_name="Oxaliplatin", source_type="regulatory", signal_type="regulatory_application",
                            source_url="https://fda/anda", evidence_text="ANDA activity", discovered_at=now, base_weight=20, confidence=1.0, fingerprint="d")
    assert aggregate_candidates([recall(2009, "a"), recall(2011, "b"), undated_filing], now=now)[0]["priority"] == "HIGH"
