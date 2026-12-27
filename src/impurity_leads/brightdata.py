"""Bright Data LinkedIn profiles: public profile data by URL, without any LinkedIn account.

Bright Data collects public, logged-out LinkedIn profile pages on its own
infrastructure ("LinkedIn people profiles - collect by URL", Web Scraper API
datasets v3). We send profile links we already hold; nothing touches the
team's LinkedIn accounts. Free tier: 5,000 records a month.

Results are stored as raw profiles (agent_raw_profiles, collection_method
LICENSED_DATA, status PENDING). They never change a contact by themselves.

The trial (scripts/brightdata_trial.py) runs on contacts whose title and
company are already known, and reports how often Bright Data returns each field
and whether it agrees with what we hold. The report has counts only, no names.
"""

from __future__ import annotations

import hashlib
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import httpx

from impurity_leads.molecule_discovery import company_tokens

API = "https://api.brightdata.com/datasets/v3"
PROFILES_DATASET = "gd_l1viktl72bvl7bjuj0"
SOURCE = "brightdata"


class BrightDataError(RuntimeError):
    pass


class BrightData:
    """Minimal client: trigger a collection, wait for it, download the records."""

    def __init__(self, api_key: str, http: httpx.Client | None = None, *, sleep: Callable[[float], None] = time.sleep,
                 poll_seconds: float = 10, max_wait_seconds: float = 1200):
        if not api_key:
            raise BrightDataError("BRIGHTDATA_API_KEY is not set")
        self.http = http or httpx.Client(timeout=60)
        self.headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        self.sleep = sleep
        self.poll_seconds = poll_seconds
        self.max_wait_seconds = max_wait_seconds

    def _check(self, response: httpx.Response, what: str) -> httpx.Response:
        if response.status_code in (401, 403):
            raise BrightDataError(f"{what}: the API key was refused ({response.status_code})")
        if response.status_code >= 400:
            raise BrightDataError(f"{what}: HTTP {response.status_code} {response.text[:200]}")
        return response

    def profiles(self, urls: list[str]) -> list[dict]:
        if not urls:
            return []
        trigger = self._check(self.http.post(
            f"{API}/trigger", headers=self.headers, json=[{"url": url} for url in urls],
            params={"dataset_id": PROFILES_DATASET, "format": "json", "include_errors": "true"}), "trigger")
        snapshot = (trigger.json() or {}).get("snapshot_id")
        if not snapshot:
            raise BrightDataError(f"trigger: no snapshot_id in {trigger.text[:200]}")
        waited = 0.0
        while True:
            status = (self._check(self.http.get(f"{API}/progress/{snapshot}", headers=self.headers), "progress").json() or {}).get("status")
            if status == "ready":
                break
            if status in ("failed", "canceled"):
                raise BrightDataError(f"collection {snapshot} {status}")
            if waited >= self.max_wait_seconds:
                raise BrightDataError(f"collection {snapshot} not ready after {int(waited)} s (status {status})")
            self.sleep(self.poll_seconds)
            waited += self.poll_seconds
        for _ in range(30):
            response = self._check(self.http.get(f"{API}/snapshot/{snapshot}", headers=self.headers, params={"format": "json"}), "snapshot")
            if response.status_code == 202:  # still being prepared for download
                self.sleep(self.poll_seconds)
                continue
            data = response.json()
            return data if isinstance(data, list) else [data]
        raise BrightDataError(f"snapshot {snapshot} was never ready to download")


def norm_url(url: str | None) -> str:
    url = re.sub(r"^https?://([a-z]{2,3}\.)?(www\.)?", "", (url or "").strip().lower())
    return re.sub(r"([?#].*$)|(/+$)", "", url)


def _text(value: Any) -> str | None:
    value = value.strip() if isinstance(value, str) else value
    return value or None


def _experience(record: dict) -> list[dict]:
    out = []
    for item in record.get("experience") or []:
        if not isinstance(item, dict):
            continue
        company = _text(item.get("company")) or _text(item.get("company_name"))
        roles = item.get("positions") if isinstance(item.get("positions"), list) and item.get("positions") else [item]
        for role in roles:
            if not isinstance(role, dict):
                continue
            entry = {"company": company or _text(role.get("company")), "title": _text(role.get("title")),
                     "start": _text(role.get("start_date")), "end": _text(role.get("end_date")),
                     "description": _text(role.get("description")), "location": _text(role.get("location"))}
            if entry["title"] or entry["company"]:
                out.append(entry)
    return out


def _education(record: dict) -> list[dict]:
    out = []
    for item in record.get("education") or record.get("educations_details") or []:
        if isinstance(item, str):
            item = {"title": item}
        if not isinstance(item, dict):
            continue
        entry = {"institution": _text(item.get("title")) or _text(item.get("school")) or _text(item.get("institute")),
                 "degree": _text(item.get("degree")), "field": _text(item.get("field")),
                 "start": _text(str(item.get("start_year") or "")), "end": _text(str(item.get("end_year") or ""))}
        if entry["institution"]:
            out.append(entry)
    return out


def _list(record: dict, key: str) -> list:
    value = record.get(key)
    return [v for v in value if v] if isinstance(value, list) else []


def current_company(record: dict) -> str | None:
    company = record.get("current_company")
    return (_text(company.get("name")) if isinstance(company, dict) else _text(company)) or _text(record.get("current_company_name"))


def to_profile_data(record: dict) -> dict:
    """Bright Data's record in the raw-profile shape (docs/agent-raw-profiles.md). Unknown stays null/empty."""
    experience = _experience(record)
    return {
        "full_name": _text(record.get("name")),
        "headline": _text(record.get("position")),
        "current_company": current_company(record),
        "current_title": _text(record.get("position")) or (experience[0]["title"] if experience else None),
        "location": _text(record.get("city")) or _text(record.get("location")),
        "country_code": _text(record.get("country_code")),
        "summary": _text(record.get("about")),
        "experience": experience,
        "education": _education(record),
        "certifications": _list(record, "certifications"),
        "languages": _list(record, "languages"),
        "projects": _list(record, "projects"),
        "publications": _list(record, "publications"),
        "patents": _list(record, "patents"),
        "awards": _list(record, "honors_and_awards"),
        "memberships": _list(record, "organizations"),
        "collection_notes": "Bright Data LinkedIn people profiles (public, logged-out collection by URL).",
    }


_STOP = {"and", "of", "the", "for", "at", "in", "&", "-", "sr", "senior", "jr"}


def _words(text: str | None) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if w not in _STOP and len(w) > 1}


def title_agrees(ours: str | None, theirs: str | None) -> bool | None:
    a, b = _words(ours), _words(theirs)
    if not a or not b:
        return None
    return len(a & b) / min(len(a), len(b)) >= 0.5


def company_agrees(ours: str | None, theirs: str | None) -> bool | None:
    tokens = [t for t in company_tokens(ours or "") if len(t) >= 3]
    if not tokens or not theirs:
        return None
    return any(t in (theirs or "").lower() for t in tokens)


def store_raw_profile(client, contact: dict, company_name: str | None, record: dict, now: datetime) -> str:
    """Save one record as the contact's next raw-profile version (PENDING). Returns CREATED / NEW_VERSION / DUPLICATE."""
    data = to_profile_data(record)
    identity = f"contact:{contact['id']}"
    content = {"profile": data, "raw": record}
    digest = hashlib.md5(json.dumps(content, sort_keys=True, default=str).encode()).hexdigest()
    latest = (client.table("agent_raw_profiles").select("id,version,content_hash")
              .eq("identity_key", identity).eq("is_latest", True).limit(1).execute().data or [])
    if latest and latest[0]["content_hash"] == digest:
        return "DUPLICATE"
    if latest:
        client.table("agent_raw_profiles").update({"is_latest": False, "updated_at": now.isoformat()}).eq("id", latest[0]["id"]).execute()
    client.table("agent_raw_profiles").insert({
        "identity_key": identity, "version": (latest[0]["version"] + 1) if latest else 1, "is_latest": True,
        "previous_id": latest[0]["id"] if latest else None, "contact_id": contact["id"], "company_id": contact.get("company_id"),
        "profile_url": contact.get("profile_url"), "full_name": data["full_name"] or contact.get("display_name"),
        "current_company": data["current_company"], "current_title": data["current_title"], "profile_data": data,
        "raw_source_data": record, "source_urls": [contact.get("profile_url")], "collection_method": "LICENSED_DATA",
        "content_hash": digest, "payload_bytes": len(json.dumps(content, default=str)), "collected_at": now.isoformat(),
    }).execute()
    return "NEW_VERSION" if latest else "CREATED"


def trial_contacts(client, limit: int) -> list[dict]:
    """Visible contacts with a LinkedIn profile link and a known title, most recently verified first."""
    rows = (client.table("contacts").select("id,company_id,display_name,title,profile_url,last_verified_at")
            .is_("hidden_reason", "null").is_("merged_into_contact_id", "null").ilike("profile_url", "%linkedin.com/in/%")
            .not_.is_("title", "null").order("last_verified_at", desc=True, nullsfirst=False).limit(limit).execute().data or [])
    return rows


def run_brightdata_trial(client, api: BrightData, *, limit: int = 20, out_dir: Path | str | None = None,
                         store: bool = True, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    contacts = trial_contacts(client, limit)
    company_ids = sorted({c["company_id"] for c in contacts if c.get("company_id")})
    companies = {}
    if company_ids:
        for row in client.table("companies").select("id,legal_name,normalized_name").in_("id", company_ids).execute().data or []:
            companies[row["id"]] = row.get("legal_name") or row.get("normalized_name")
    records = api.profiles([c["profile_url"] for c in contacts])
    by_url: dict[str, dict] = {}
    for record in records:
        for key in (record.get("input_url"), (record.get("input") or {}).get("url") if isinstance(record.get("input"), dict) else None, record.get("url")):
            if key and norm_url(key) not in by_url:
                by_url[norm_url(key)] = record

    fields = ["name", "position", "current_company", "about", "experience", "education", "certifications", "languages", "publications"]
    summary: dict[str, Any] = {"asked": len(contacts), "returned": 0, "errors": 0, "fields": {f: 0 for f in fields},
                               "title_checked": 0, "title_agrees": 0, "company_checked": 0, "company_agrees": 0, "stored": {}}
    for contact in contacts:
        record = by_url.get(norm_url(contact["profile_url"]))
        if not record:
            continue
        if record.get("error") or record.get("error_code"):
            summary["errors"] += 1
            continue
        summary["returned"] += 1
        data = to_profile_data(record)
        present = {"name": data["full_name"], "position": data["headline"], "current_company": data["current_company"],
                   "about": data["summary"], "experience": data["experience"], "education": data["education"],
                   "certifications": data["certifications"], "languages": data["languages"], "publications": data["publications"]}
        for field, value in present.items():
            summary["fields"][field] += 1 if value else 0
        title = title_agrees(contact.get("title"), data["current_title"])
        if title is not None:
            summary["title_checked"] += 1
            summary["title_agrees"] += 1 if title else 0
        company = company_agrees(companies.get(contact.get("company_id")), data["current_company"]
                                 or " ".join(e["company"] or "" for e in data["experience"][:1]))
        if company is not None:
            summary["company_checked"] += 1
            summary["company_agrees"] += 1 if company else 0
        if store:
            outcome = store_raw_profile(client, contact, companies.get(contact.get("company_id")), record, now)
            summary["stored"][outcome] = summary["stored"].get(outcome, 0) + 1
    if out_dir is not None:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / "README.md").write_text(build_trial_report(summary, now), encoding="utf-8")
    return summary


def _pct(part: int, whole: int) -> str:
    return f"{part} of {whole} ({round(100 * part / whole)}%)" if whole else "0"


def build_trial_report(summary: dict, now: datetime) -> str:
    returned = summary["returned"]
    lines = [
        "# Bright Data trial", "",
        f"Run {now.strftime('%Y-%m-%d %H:%M')} UTC by `scripts/brightdata_trial.py`. Counts only; no names (public repo).", "",
        "Public LinkedIn profile data from Bright Data, collected by URL on Bright Data's own systems, without any LinkedIn account.",
        "Tried on contacts whose title and company we already hold, to see how often each field comes back and whether it agrees.", "",
        "## Coverage", "",
        f"- Profiles asked for: {summary['asked']}",
        f"- Returned: {_pct(returned, summary['asked'])}",
        f"- Errors (private, removed or blocked): {summary['errors']}", "",
        "| Field | Filled |", "|---|---:|",
    ]
    lines += [f"| {field.replace('_', ' ')} | {_pct(count, returned)} |" for field, count in summary["fields"].items()]
    lines += ["", "## Agreement with what we hold", "",
              f"- Current title agrees: {_pct(summary['title_agrees'], summary['title_checked'])}",
              f"- Current company agrees: {_pct(summary['company_agrees'], summary['company_checked'])}", "",
              "Disagreement can mean either side is out of date (a job change since we recorded them).", "",
              f"Stored as raw profiles (PENDING, nothing applied to contacts): {summary['stored'] or 'none'}", ""]
    return "\n".join(lines)


# --- Monthly enrich -----------------------------------------------------------
# Once a month, for people we sell to (QC, analytical, regulatory, CMC, R&D) who
# have a LinkedIn link: fetch the public profile, keep it as a raw profile, and
# put proposals on the Research page (nothing changes until someone approves):
#   - a different current company -> a "left the company" flag
#   - education we don't hold, plus their About text (saved as a note on approval)

BUYER_ROLE = re.compile(
    r"quality|analytic|\bcmc\b|regulat|impurit|r&d|research|chemist|chemistry|\bqa\b|\bqc\b|\bgmp\b|validation|"
    r"stability|scien|formulation|toxicolog|pharmaceutical development|process development|drug development|"
    r"product development|analytical development|procure|sourcing|laborator",
    re.I,
)
NOT_BUYER = re.compile(r"business development|commercial|marketing|sales|financ|legal|counsel|human resources|\bhr\b|"
                       r"chief executive|\bceo\b|\bcfo\b|digital|investor", re.I)
REFRESH_DAYS = 25
SOURCE = "BRIGHT_DATA"


def is_buyer(contact: dict) -> bool:
    text = " ".join(filter(None, [contact.get("title"), contact.get("department")]))
    return bool(BUYER_ROLE.search(text)) and not NOT_BUYER.search(text)


def _iso_ago(now: datetime, days: int) -> str:
    from datetime import timedelta
    return (now - timedelta(days=days)).isoformat()


def _current(contact: dict) -> dict:
    return {"name": contact.get("display_name"), "title": contact.get("title"), "department": contact.get("department"),
            "linkedin_url": contact.get("profile_url"), "email": contact.get("primary_email")}


def propose(client, contact: dict, company_name: str | None, record: dict, has_education: bool) -> str:
    """Put one Bright Data result on the Research page. Returns MOVED / PROPOSED / NOTHING_NEW."""
    data = to_profile_data(record)
    url = contact["profile_url"]
    base = {"key_id": None, "kind": "PROFILE", "company_id": contact.get("company_id"), "contact_id": contact["id"],
            "person_name": contact.get("display_name")}
    if company_agrees(company_name, data["current_company"]) is False:
        reason = (f"Public LinkedIn profile (via Bright Data) lists current company: {data['current_company']}. "
                  f"We have: {company_name}.")
        client.table("agent_submissions").insert({**base, "payload": {
            "flag": "LEFT_COMPANY", "new_company": data["current_company"], "reason": reason, "evidence_urls": [url],
            "current": _current(contact), "source": SOURCE}}).execute()
        return "MOVED"
    education = [] if has_education else [
        {"institution": e["institution"], "degree": e.get("degree"), "field": e.get("field"), "end_date": e.get("end")}
        for e in data["education"] if e.get("institution")][:4]
    about = data["summary"]
    if not education and not about:
        return "NOTHING_NEW"
    payload: dict[str, Any] = {"evidence_urls": [url], "current": _current(contact), "source": SOURCE}
    if education:
        payload["education"] = education
    if about:
        payload["reason"] = f"About (public LinkedIn profile, via Bright Data): {about[:480]}"
    client.table("agent_submissions").insert({**base, "payload": payload}).execute()
    return "PROPOSED"


def run_brightdata_monthly(client, api: BrightData, *, limit: int = 200, out_dir: Path | str | None = None,
                           now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    cutoff = _iso_ago(now, REFRESH_DAYS)
    rows = (client.table("contacts").select("id,company_id,display_name,title,department,profile_url,primary_email")
            .is_("hidden_reason", "null").is_("merged_into_contact_id", "null").ilike("profile_url", "%linkedin.com/in/%")
            .limit(5000).execute().data or [])
    buyers = [c for c in rows if is_buyer(c)]
    ids = [c["id"] for c in buyers]
    raw = {}
    recent_proposals, pending, educated = set(), set(), set()
    if ids:
        for r in (client.table("agent_raw_profiles").select("contact_id,collected_at,raw_source_data")
                  .in_("contact_id", ids).eq("collection_method", "LICENSED_DATA").eq("is_latest", True).execute().data or []):
            raw[r["contact_id"]] = r
        for s in (client.table("agent_submissions").select("contact_id,status,created_at,payload")
                  .in_("contact_id", ids).eq("kind", "PROFILE").execute().data or []):
            if s.get("status") == "PENDING":
                pending.add(s["contact_id"])
            if (s.get("payload") or {}).get("source") == SOURCE and (s.get("created_at") or "") >= cutoff:
                recent_proposals.add(s["contact_id"])
        educated = {r["contact_id"] for r in client.table("contact_education").select("contact_id").in_("contact_id", ids).execute().data or []}

    def fresh(c):
        return c["id"] in raw and (raw[c["id"]].get("collected_at") or "") >= cutoff

    todo = [c for c in buyers if c["id"] not in recent_proposals and c["id"] not in pending]
    # Free first (already fetched this month), then never fetched, then the oldest.
    todo.sort(key=lambda c: (0 if fresh(c) else 1 if c["id"] not in raw else 2, (raw.get(c["id"]) or {}).get("collected_at") or ""))
    reuse = [c for c in todo if fresh(c)]
    fetch = [c for c in todo if not fresh(c)][: max(0, limit)]

    company_ids = sorted({c["company_id"] for c in reuse + fetch if c.get("company_id")})
    companies = {}
    if company_ids:
        for row in client.table("companies").select("id,legal_name,normalized_name").in_("id", company_ids).execute().data or []:
            companies[row["id"]] = row.get("legal_name") or row.get("normalized_name")

    by_url: dict[str, dict] = {}
    if fetch:
        for record in api.profiles([c["profile_url"] for c in fetch]):
            for key in (record.get("input_url"), (record.get("input") or {}).get("url") if isinstance(record.get("input"), dict) else None, record.get("url")):
                if key and norm_url(key) not in by_url:
                    by_url[norm_url(key)] = record

    summary: dict[str, Any] = {"buyers_with_linkedin": len(buyers), "skipped_pending_or_recent": len(buyers) - len(todo),
                               "reused": len(reuse), "fetched": len(fetch), "returned": 0, "errors": 0,
                               "outcomes": {"MOVED": 0, "PROPOSED": 0, "NOTHING_NEW": 0}, "education_added": 0, "about_added": 0}
    reuse_ids = {c["id"] for c in reuse}
    for contact in reuse + fetch:
        if contact["id"] in reuse_ids:
            record = raw[contact["id"]].get("raw_source_data") or {}
        else:
            record = by_url.get(norm_url(contact["profile_url"]))
            if not record:
                continue
            if record.get("error") or record.get("error_code"):
                summary["errors"] += 1
                continue
            store_raw_profile(client, contact, companies.get(contact.get("company_id")), record, now)
        summary["returned"] += 1
        data = to_profile_data(record)
        outcome = propose(client, contact, companies.get(contact.get("company_id")), record, contact["id"] in educated)
        summary["outcomes"][outcome] += 1
        if outcome == "PROPOSED":
            summary["education_added"] += 1 if (contact["id"] not in educated and data["education"]) else 0
            summary["about_added"] += 1 if data["summary"] else 0
    if out_dir is not None:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / "monthly.md").write_text(build_monthly_report(summary, now), encoding="utf-8")
    return summary


def build_monthly_report(summary: dict, now: datetime) -> str:
    o = summary["outcomes"]
    return "\n".join([
        "# Bright Data monthly check", "",
        f"Run {now.strftime('%Y-%m-%d %H:%M')} UTC by `scripts/brightdata_monthly.py`. Counts only; no names (public repo).", "",
        "Public LinkedIn profiles (via Bright Data, no LinkedIn account) for QC, analytical, regulatory, CMC and R&D contacts.",
        "Everything below waits on the Research page for approval; nothing was changed on contacts.", "",
        f"- Buyer contacts with a LinkedIn link: {summary['buyers_with_linkedin']}",
        f"- Skipped (update already pending, or checked in the last {REFRESH_DAYS} days): {summary['skipped_pending_or_recent']}",
        f"- Fetched from Bright Data: {summary['fetched']} (credits used); reused this month's: {summary['reused']}",
        f"- Profiles returned: {summary['returned']}; errors (private or removed): {summary['errors']}", "",
        f"- Possible moves flagged (different current company): {o['MOVED']}",
        f"- Profile updates proposed: {o['PROPOSED']} (education for {summary['education_added']}, About text for {summary['about_added']})",
        f"- Nothing new: {o['NOTHING_NEW']}", "",
    ])
