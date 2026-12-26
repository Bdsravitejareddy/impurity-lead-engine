#!/usr/bin/env python3
"""Fill empty Contact 360 profiles from OpenAlex and ORCID public records.

audit  read-only: looks people up and prints what would be written.
apply  writes sources, works, affiliation years, ORCID employment/education,
       research topics and a one-line publication summary.

Contacts with no career or no work history are checked, people linked to
opportunities first, never-checked before least-recently-checked; anyone
checked in the last --recheck-days is left alone. Rows use deterministic ids,
so reruns refresh instead of duplicating, and rows people entered are never
changed. OpenAlex is free; set OPENALEX_API_KEY (free key) for a larger daily
allowance, otherwise the run stays within the shared no-key allowance.
"""
from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from impurity_leads.molecule_discovery import http_get_json
from impurity_leads.profile_enrichment import SOURCE_KIND, BudgetExhausted, Budgeted, _title_key, plan_contact

NO_KEY_REQUESTS = 80
KEY_REQUESTS = 900


def _client():
    from supabase import create_client

    url = os.environ.get("SUPABASE_URL")
    key = os.environ.get("SUPABASE_SECRET_KEY") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise RuntimeError("supabase_credentials_missing")
    return create_client(url, key)


def _rows(client, table: str, columns: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    start = 0
    while True:
        batch = list(getattr(client.table(table).select(columns).range(start, start + 999).execute(), "data", None) or [])
        out += batch
        if len(batch) < 1000:
            return out
        start += 1000


def _group(rows: list[dict[str, Any]], key: str = "contact_id") -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        out.setdefault(str(row.get(key)), []).append(row)
    return out


def select_contacts(contacts, companies, positions, works, links, checks, *, limit: int, recheck_days: int, now: datetime):
    """Thin, unmerged contacts with a company, linked first, never/least recently checked first."""
    cutoff = (now - timedelta(days=recheck_days)).isoformat()
    eligible = []
    for contact in contacts:
        cid = str(contact["id"])
        if contact.get("merged_into_contact_id") or not companies.get(str(contact.get("company_id"))):
            continue
        if cid in positions and cid in works:
            continue
        checked = max((str(row.get("accessed_at") or row.get("fetched_at") or "") for row in checks.get(cid, [])), default="")
        if checked and checked >= cutoff:
            continue
        eligible.append((bool(checked), checked, cid not in links, str(contact.get("display_name") or ""), contact))
    eligible.sort(key=lambda item: item[:4])
    return [item[-1] for item in eligible[:limit]]


def write_plan(client, plan) -> None:
    # A source row may already exist for the same URL (e.g. an ORCID record found
    # by molecule discovery). Keep its id, so nothing that points at it breaks.
    remap: dict[str, str] = {}
    for source in plan.sources:
        found = getattr(client.table("contact_sources").select("id,source_kind").eq("contact_id", plan.contact_id).eq("url", source["url"]).limit(1).execute(), "data", None) or []
        if found and str(found[0]["id"]) != source["id"]:
            remap[source["id"]] = str(found[0]["id"])
        if found and found[0].get("source_kind") != SOURCE_KIND:
            continue  # someone else's row: point at it, never rewrite it
        client.table("contact_sources").upsert(source, on_conflict="contact_id,url").execute()
    if remap:
        for rows in (plan.works, plan.positions, plan.education, plan.claims, plan.themes):
            for row in rows:
                row["source_ids"] = [remap.get(value, value) for value in row.get("source_ids") or []]
    for table, rows in (("contact_works", plan.works), ("contact_positions", plan.positions),
                        ("contact_education", plan.education), ("contact_claims", plan.claims)):
        if rows:
            client.table(table).upsert(rows, on_conflict="id").execute()
    if plan.themes:
        client.table("contact_themes").upsert(plan.themes, on_conflict="contact_id,theme", ignore_duplicates=True).execute()
    if plan.profile_url:
        client.table("contacts").update({"profile_url": plan.profile_url}).eq("id", plan.contact_id).is_("profile_url", "null").execute()


def run(mode: str = "audit", limit: int = 150, recheck_days: int = 30) -> dict[str, Any]:
    client = _client()
    now = datetime.now(timezone.utc)
    contacts = _rows(client, "contacts", "id,display_name,company_id,merged_into_contact_id,profile_url")
    companies = {str(row["id"]): str(row.get("legal_name") or "") for row in _rows(client, "companies", "id,legal_name")}
    positions = _group(_rows(client, "contact_positions", "contact_id"))
    works = _group(_rows(client, "contact_works", "contact_id,title"))
    themes = _group(_rows(client, "contact_themes", "contact_id,theme"))
    links = {str(row.get("contact_id")) for row in _rows(client, "opportunity_contacts", "contact_id")}
    checks = _group([row for row in _rows(client, "contact_sources", "contact_id,source_kind,accessed_at,fetched_at") if row.get("source_kind") == SOURCE_KIND])

    key = os.environ.get("OPENALEX_API_KEY", "").strip()
    openalex = Budgeted(http_get_json, max_requests=KEY_REQUESTS if key else NO_KEY_REQUESTS, params={"api_key": key} if key else None)
    orcid = Budgeted(http_get_json, max_requests=400, delay_seconds=0.5)

    picked = select_contacts(contacts, companies, positions, works, links, checks, limit=limit, recheck_days=recheck_days, now=now)
    report: dict[str, Any] = {"mode": mode, "generated_at": now.isoformat(), "openalex_key": bool(key), "eligible_checked": 0,
                              "matched": 0, "ambiguous": 0, "no_match": 0, "skipped": 0, "errors": 0, "budget_exhausted": False,
                              "rows": {"works": 0, "positions": 0, "education": 0, "themes": 0, "profile_urls": 0}, "profiles": []}
    for contact in picked:
        cid = str(contact["id"])
        try:
            plan = plan_contact(contact, companies[str(contact["company_id"])], openalex,
                                existing_titles={_title_key(str(row.get("title") or "")) for row in works.get(cid, [])},
                                existing_themes={str(row.get("theme") or "") for row in themes.get(cid, [])}, orcid_fetch=orcid)
        except BudgetExhausted:
            report["budget_exhausted"] = True
            break
        except Exception as exc:  # one bad record must not stop the run
            report["errors"] += 1
            report["profiles"].append({"contact_id": cid, "status": "ERROR", "error": type(exc).__name__})
            continue
        if contact.get("profile_url"):
            plan.profile_url = None
        report["eligible_checked"] += 1
        report[{"MATCHED": "matched", "AMBIGUOUS": "ambiguous", "NO_MATCH": "no_match"}.get(plan.match.status, "skipped")] += 1
        for name, rows in (("works", plan.works), ("positions", plan.positions), ("education", plan.education), ("themes", plan.themes)):
            report["rows"][name] += len(rows)
        report["rows"]["profile_urls"] += int(bool(plan.profile_url))
        report["profiles"].append(plan.summary())
        if mode == "apply":
            try:
                write_plan(client, plan)
            except Exception as exc:
                report["errors"] += 1
                report["profiles"][-1]["write_error"] = type(exc).__name__
    report["openalex_requests"] = openalex.requests
    report["orcid_requests"] = orcid.requests
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("audit", "apply"), default="audit")
    parser.add_argument("--limit", type=int, default=150)
    parser.add_argument("--recheck-days", type=int, default=30)
    args = parser.parse_args()
    print(json.dumps(run(args.mode, args.limit, args.recheck_days), default=str, sort_keys=True))


if __name__ == "__main__":
    main()
