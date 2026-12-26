"""Claude lead analysis: the data hand-off for the daily cloud scheduled task.

The scheduled task (a Claude agent in the cloud) runs two commands:

    python scripts/claude_analysis.py export --out leads.json
    python scripts/claude_analysis.py import analyses.json --model <model>

``export`` writes the HOT/HIGH leads due for analysis (never analysed first,
then the oldest; anything analysed in the last week is skipped) with their
evidence and contacts. The agent reads that file, writes one analysis per
lead, and ``import`` validates them and saves them to ``lead_analyses``,
which the dashboard shows on each lead's page.

Nothing here calls a model: the agent itself does the analysis.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from typing import Any

POOL = 300
DEFAULT_LIMIT = 15
REANALYSE_AFTER_DAYS = 7
MAX_SIGNALS = 12
MAX_CONTACTS = 6
VERDICTS = {"PURSUE", "WATCH", "NOISE"}
TEXT_FIELDS = {"why_now": 600, "what_to_offer": 500, "who_to_contact": 400, "opening_line": 400, "risks": 400}


def _data(response: Any) -> list[dict]:
    return list(getattr(response, "data", None) or [])


def _parse(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")) if value else None
    except ValueError:
        return None


def export_batch(client: Any, *, limit: int = DEFAULT_LIMIT, now: datetime | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    pool = _data(client.table("opportunities").select("id,company_id,molecule_id,priority,score,status")
                 .in_("priority", ["HOT", "HIGH"]).neq("status", "dismissed").order("score", desc=True).limit(POOL).execute())
    if not pool:
        return []
    ids = [row["id"] for row in pool]
    analysed = {row["opportunity_id"]: _parse(row.get("analysed_at"))
                for row in _data(client.table("lead_analyses").select("opportunity_id,analysed_at").in_("opportunity_id", ids).execute())}
    cutoff = now - timedelta(days=REANALYSE_AFTER_DAYS)
    due = [row for row in pool if not analysed.get(row["id"]) or analysed[row["id"]] < cutoff]
    due.sort(key=lambda row: (row["id"] in analysed, str(analysed.get(row["id"]) or ""), -float(row.get("score") or 0)))
    batch = []
    for row in due[:limit]:
        company = (_data(client.table("companies").select("id,legal_name,normalized_name,domain,country")
                         .eq("id", row["company_id"]).limit(1).execute()) or [{}])[0]
        molecule = (_data(client.table("molecules").select("id,canonical_name")
                          .eq("id", row["molecule_id"]).limit(1).execute()) or [{}])[0]
        signals = _data(client.table("signals").select("source_type,signal_type,event_date,evidence_text,source_url")
                        .eq("company_id", row["company_id"]).eq("molecule_id", row["molecule_id"])
                        .order("event_date", desc=True).limit(MAX_SIGNALS).execute())
        contacts = _data(client.table("contacts").select("display_name,title,primary_email,email_status,role_fit_score")
                         .eq("company_id", row["company_id"]).is_("merged_into_contact_id", "null").is_("hidden_reason", "null")
                         .order("role_fit_score", desc=True).limit(MAX_CONTACTS).execute())
        batch.append({
            "opportunity_id": row["id"],
            "company": company.get("legal_name") or company.get("normalized_name"),
            "domain": company.get("domain"), "country": company.get("country"),
            "molecule": molecule.get("canonical_name"),
            "priority": row.get("priority"), "score": row.get("score"),
            "evidence": [{"type": s.get("signal_type") or s.get("source_type"), "date": s.get("event_date"),
                          "text": str(s.get("evidence_text") or "")[:400], "url": s.get("source_url")} for s in signals],
            "contacts": [{"name": c.get("display_name"), "title": c.get("title"), "email": c.get("primary_email"),
                          "email_status": c.get("email_status")} for c in contacts],
        })
    return batch


def validate(item: dict, known: set[str] | None = None) -> tuple[dict | None, str | None]:
    """A clean row for lead_analyses, or (None, reason)."""
    opportunity_id = str(item.get("opportunity_id") or "").strip()
    if not opportunity_id:
        return None, "missing opportunity_id"
    if known is not None and opportunity_id not in known:
        return None, f"{opportunity_id}: not an exported lead"
    verdict = str(item.get("verdict") or "").strip().upper()
    if verdict not in VERDICTS:
        return None, f"{opportunity_id}: verdict must be one of {sorted(VERDICTS)}"
    row: dict[str, Any] = {"opportunity_id": opportunity_id, "verdict": verdict}
    for field, limit in TEXT_FIELDS.items():
        value = " ".join(str(item.get(field) or "").split())
        row[field] = value[:limit] or None
    if not row["why_now"]:
        return None, f"{opportunity_id}: why_now is required"
    try:
        confidence = float(item.get("confidence"))
        row["confidence"] = min(1.0, max(0.0, confidence))
    except (TypeError, ValueError):
        row["confidence"] = None
    urls = item.get("evidence_urls") or []
    row["evidence_urls"] = [str(url) for url in urls if str(url).startswith("http")][:8] if isinstance(urls, list) else []
    return row, None


def import_analyses(client: Any, items: list[dict], *, model: str, exported: list[dict] | None = None,
                    now: datetime | None = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    known = {str(lead["opportunity_id"]) for lead in exported} if exported is not None else None
    counts = {str(lead["opportunity_id"]): len(lead.get("evidence") or []) for lead in exported or []}
    saved, errors = 0, []
    for item in items:
        row, error = validate(item if isinstance(item, dict) else {}, known)
        if error:
            errors.append(error)
            continue
        row.update(model=model, analysed_at=now.isoformat(), evidence_count=counts.get(row["opportunity_id"]))
        try:
            client.table("lead_analyses").upsert(row, on_conflict="opportunity_id").execute()
            saved += 1
        except Exception as exc:  # keep going; report at the end
            errors.append(f"{row['opportunity_id']}: {type(exc).__name__}: {str(exc)[:160]}")
    return {"saved": saved, "rejected": len(errors), "errors": errors}


def _client():
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SECRET_KEY")
    if not url or not key:
        sys.exit("SUPABASE_URL and SUPABASE_SECRET_KEY must be set in the cloud environment.")
    from supabase import create_client
    return create_client(url, key)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    export = sub.add_parser("export")
    export.add_argument("--out", default="leads.json")
    export.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    imp = sub.add_parser("import")
    imp.add_argument("path")
    imp.add_argument("--model", default="claude")
    imp.add_argument("--leads", default="leads.json", help="the export file, to reject ids that were not exported")
    args = parser.parse_args(argv)
    client = _client()
    if args.command == "export":
        batch = export_batch(client, limit=args.limit)
        with open(args.out, "w") as handle:
            json.dump(batch, handle, indent=1, default=str)
        print(json.dumps({"exported": len(batch), "out": args.out}))
        return 0
    with open(args.path) as handle:
        items = json.load(handle)
    exported = None
    if args.leads and os.path.exists(args.leads):
        with open(args.leads) as handle:
            exported = json.load(handle)
    result = import_analyses(client, items if isinstance(items, list) else [], model=args.model, exported=exported)
    print(json.dumps(result))
    return 0 if result["saved"] or not items else 1


if __name__ == "__main__":
    raise SystemExit(main())
