from collections import Counter, defaultdict
from datetime import datetime, timezone

from impurity_leads.models import Opportunity, Signal
from impurity_leads.normalize import normalize_company_name, normalize_molecule_name
from impurity_leads.score import IMPURITY_SIGNAL_TYPES, buyer_fit, score_with_fit

_ROLE_MAP = {
    "impurity_characterization": ["Head/Director Analytical R&D"],
    "degradation_product": ["Head/Director Analytical R&D"],
    "nitrosamine_ndsri": ["Analytical Development", "Quality", "Regulatory CMC"],
    "genotoxic_impurity": ["Analytical Development", "Regulatory CMC"],
    "reference_standard": ["Analytical R&D", "Strategic Sourcing/Procurement"],
    "direct_impurity_rfq": ["Analytical R&D", "Strategic Sourcing/Procurement"],
    "impurity_recall": ["Head of Quality", "Analytical R&D", "Regulatory CMC"],
}


# HOT means "act now": the newest dated evidence must be this recent. Older
# impurity evidence still scores (it stays relevant) but tops out at HIGH.
HOT_RECENCY_DAYS = 730


def is_recent(signals: list[Signal], now: datetime | None = None) -> bool:
    # Undated impurity evidence (a live RFQ, job or site page) counts from when we
    # found it. Undated filing records ("FDA application activity") say nothing
    # about when the work happened, so they never make a lead recent.
    dates = [s.event_date or (s.discovered_at if s.signal_type in IMPURITY_SIGNAL_TYPES or s.signal_type == "direct_impurity_rfq" else None)
             for s in signals]
    dates = [d for d in dates if d]
    if not dates:
        return False
    newest = max(dates)
    now = now or datetime.now(timezone.utc)
    if newest.tzinfo is None:
        newest = newest.replace(tzinfo=timezone.utc)
    return (now - newest).days <= HOT_RECENCY_DAYS


def _priority(score: int, signal_types: set[str], recent: bool = True) -> str | None:
    has_impurity_evidence = bool(signal_types & IMPURITY_SIGNAL_TYPES)
    if "direct_impurity_rfq" in signal_types:
        return "HOT" if recent else "HIGH"
    if score >= 80 and has_impurity_evidence:
        return "HOT" if recent else "HIGH"
    if score >= 65 and has_impurity_evidence:
        return "HIGH"
    if score >= 50:
        return "REVIEW"
    return None


def aggregate_opportunities(signals: list[Signal]) -> list[Opportunity]:
    return [Opportunity(**candidate) for candidate in aggregate_candidates(signals) if candidate["priority"] is not None]


def aggregate_candidates(signals: list[Signal], now: datetime | None = None) -> list[dict]:
    """Aggregate every resolved company/molecule pair, including unqualified ones.

    Qualification remains controlled by ``priority``; retaining the candidate
    metadata allows later signals to rescore and promote the same pair without
    creating a duplicate opportunity.
    """
    # Group on the same normalized keys storage upserts on; grouping on display
    # strings split "Pfizer" and "Pfizer Inc" into rival scores for one row.
    grouped: dict[tuple[str, str], list[Signal]] = defaultdict(list)
    for signal in signals:
        if signal.company_name and signal.molecule_name:
            grouped[(normalize_company_name(signal.company_name), normalize_molecule_name(signal.molecule_name))].append(signal)

    output: list[dict] = []
    for group in grouped.values():
        company = Counter(s.company_name for s in group).most_common(1)[0][0]
        molecule = Counter(s.molecule_name for s in group).most_common(1)[0][0]
        unique = list({s.fingerprint: s for s in group}.values())
        score = score_with_fit(company, unique, now=now)
        _, fit_reason = buyer_fit(company, unique)
        signal_types = {s.signal_type for s in unique}
        priority = _priority(score, signal_types, recent=is_recent(unique, now))

        needs = sorted({s.metadata_json.get("need_type", s.signal_type) for s in unique})
        roles: list[str] = []
        for signal_type in signal_types:
            for role in _ROLE_MAP.get(signal_type, []):
                if role not in roles:
                    roles.append(role)

        latest = max((s.event_date or s.discovered_at for s in unique), default=None)
        rationale = "; ".join(sorted({s.signal_type.replace("_", " ") for s in unique}) + ([fit_reason] if fit_reason else []))
        output.append({
            "company_name": company,
            "molecule_name": molecule,
            "score": score,
            "priority": priority,
            "likely_need_type": needs,
            "rationale": rationale,
            "decision_maker_role": roles[:3],
            "signal_fingerprints": [s.fingerprint for s in unique],
            "last_signal_at": latest,
        })
    return sorted(output, key=lambda item: item["score"], reverse=True)
