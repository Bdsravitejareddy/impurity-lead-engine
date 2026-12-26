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
