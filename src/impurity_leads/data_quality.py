"""Daily data-quality guard: catch bad company and contact data, fix the safe cases.

Every class of bad data found by hand so far gets a check here:

- COMPANY_DOMAIN: a university, government or webmail domain saved as a
  company's website (mail.polimi.it for HERITAGE PHARMS) is cleared at once;
  a website that does not name the company is raised for research; websites
  found automatically are re-fetched every 30 days and cleared when the
  homepage answers but is not the company's (a ski resort for BRECKENRIDGE,
  an online pharmacy for Ascend). A website Instinct proposed is applied when
  the homepage check agrees with it.
- COMPANY_NAME: garbled names ("4Quality Control Pharmaceuticals ALKALOID AD").
- COMPANY_COUNTRY: a missing country that the website's country ending gives.
- DUPLICATE_COMPANY: two live rows for one company (same website or same
  distinctive words, e.g. two "BRECKENRIDGE PHARM").
- CONTACT_WRONG_COMPANY: a contact with an academic email at a pharma company
  and no source affiliation that names it.
- CONTACT_EMAIL: a guessed email whose domain is not the company's.

Findings go to public.data_issues. Safe fixes are inserted and then applied
through apply_data_issue with status AUTO_FIXED, so every change is on record
with the value it replaced. The rest stay OPEN for Instinct and the team. A
dismissed issue is never raised again, and a live one never twice. Issues the
guard raised that no longer apply (the value changed) are closed as FIXED.

The detection functions take plain values so they are unit-tested without a
database; run_data_quality does the reading and writing.
"""
from __future__ import annotations

import re
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

from impurity_leads.molecule_discovery import _GENERIC_COMPANY_WORDS, INDUSTRY_WORDS, NON_COMPANY_WORDS, _words, company_match, company_tokens
from impurity_leads.seed_sources import _name_tokens, _paged, check_domain, qualified_companies
from impurity_leads.seeds import _normalize_domain

GUARD = "guard"
RECHECK_DAYS = 30
RECHECK_PER_RUN = 40
PROPOSALS_PER_RUN = 20
LIVE_STATUSES = ("OPEN", "PROPOSED", "DISMISSED")
KINDS = ("COMPANY_NAME", "COMPANY_DOMAIN", "COMPANY_COUNTRY", "DUPLICATE_COMPANY",
         "CONTACT_WRONG_COMPANY", "CONTACT_EMAIL", "OTHER")
# Websites a person or Instinct set are not second-guessed by pattern checks.
TRUSTED_DOMAIN_SOURCES = {"AGENT", "MANUAL"}
# A LEGACY website is cleared only on these failures; a redirect to another
# host (a renamed company) or a title that does not name it is raised instead.
HARD_FAILURES = {"parked", "shop"}

# ---------------------------------------------------------------------------
# Domains

_ACADEMIC_DOMAIN = re.compile(
    r"(?:^|\.)(?:edu|ac)(?:\.|$)"                       # .edu, .edu.cn, .ac.uk, .ac.in
    r"|(?:^|[.-])univ(?!ersal)"                         # univ-lyon1.fr, univie.ac.at; not universal-pharma
    r"|(?:^|\.)uni-[a-z-]+\.(?:de|at)$"                 # uni-heidelberg.de
    r"|(?:^|\.)(?:unimi|unipd|unibo|unina|unito|unifi|unipv|unisi|unige|uniroma\d|unibas|unizh|uzh|unil)\.(?:it|ch)$"
    r"|(?:^|\.)(?:tum|lmu|kit)\.(?:de|edu)$"
    r"|(?:^|\.)(?:polimi|polito|ethz|epfl|kuleuven|ugent|cnrs|inserm|csic|csir)\."
    r"|\.res\.in$|(?:^|[.-])(?:student|students|alumni|stud)(?:[.-]|$)",
    re.I,
)
_GOVERNMENT_DOMAIN = re.compile(r"(?:^|\.)(?:gov|gob|gouv|govt|gv|nic|mil|nhs)(?:\.|$)", re.I)
_WEBMAIL = {
    "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "rocketmail.com", "hotmail.com", "outlook.com",
    "live.com", "msn.com", "aol.com", "icloud.com", "me.com", "mac.com", "mail.com", "gmx.com", "gmx.net",
    "gmx.de", "web.de", "t-online.de", "mail.ru", "yandex.ru", "yandex.com", "qq.com", "163.com", "126.com",
    "yeah.net", "sina.com", "sina.cn", "sohu.com", "foxmail.com", "aliyun.com", "rediffmail.com",
    "protonmail.com", "proton.me", "naver.com", "hanmail.net", "daum.net", "zoho.com", "libero.it",
}
_WEBMAIL_FAMILY = re.compile(r"^(?:yahoo|hotmail|outlook|live|gmx|yandex)\.[a-z.]+$", re.I)

# Country endings to the names the dashboard's time-zone table expects
# (web/src/lib/sendSchedule.ts COUNTRY_ZONES), plus common ones it lacks.
# Generic endings that are not used as countries (.co, .io, .me, .ai, .tv) are absent.
TLD_COUNTRIES = {
    "in": "India", "de": "Germany", "mk": "North Macedonia", "si": "Slovenia", "hr": "Croatia", "it": "Italy",
    "ch": "Switzerland", "uk": "United Kingdom", "jp": "Japan", "cn": "China", "kr": "Korea", "fr": "France",
    "nl": "Netherlands", "dk": "Denmark", "be": "Belgium", "es": "Spain", "at": "Austria", "ie": "Ireland",
    "il": "Israel", "ca": "Canada", "eg": "Egypt", "us": "USA",
    "pl": "Poland", "hu": "Hungary", "cz": "Czech Republic", "sk": "Slovakia", "se": "Sweden", "fi": "Finland",
    "no": "Norway", "pt": "Portugal", "gr": "Greece", "tr": "Turkey", "ro": "Romania", "bg": "Bulgaria",
    "rs": "Serbia", "ba": "Bosnia and Herzegovina", "br": "Brazil", "mx": "Mexico", "ar": "Argentina",
    "au": "Australia", "sg": "Singapore", "tw": "Taiwan", "bd": "Bangladesh", "pk": "Pakistan", "jo": "Jordan",
    "sa": "Saudi Arabia", "ae": "United Arab Emirates", "za": "South Africa", "ru": "Russia", "ua": "Ukraine",
}


def clean_domain(value: str | None) -> str:
    value = (value or "").strip()
    return _normalize_domain(value) if value else ""


def domain_kind(domain: str | None) -> str | None:
    """"academic", "government" or "webmail" for a domain no company owns, else None."""
    host = clean_domain(domain)
    if not host:
        return None
    if _ACADEMIC_DOMAIN.search(host):
        return "academic"
    if _GOVERNMENT_DOMAIN.search(host):
        return "government"
    if host in _WEBMAIL or _WEBMAIL_FAMILY.match(host):
        return "webmail"
    return None


def _domain_tokens(company_name: str) -> list[str]:
    tokens = _name_tokens(company_name) or company_tokens(company_name)
    return [token for token in tokens if len(token) >= 3]


def domain_names_company(domain: str | None, company_name: str) -> bool | None:
    """True when the domain holds a distinctive word of the name ("drreddys.com"
    for "Dr. Reddy's"); None when the name has no word long enough to judge."""
    tokens = _domain_tokens(company_name)
    if not tokens:
        return None
    flat = re.sub(r"[.\-_]", "", clean_domain(domain))
    return any(token in flat for token in tokens)


def same_site(a: str | None, b: str | None) -> bool:
    """One host is the other or a subdomain of it (mail.acme.com, acme.com)."""
    a, b = clean_domain(a), clean_domain(b)
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


def country_from_domain(domain: str | None) -> str | None:
    host = clean_domain(domain)
    if "." not in host:
        return None
    return TLD_COUNTRIES.get(host.rsplit(".", 1)[-1])


# ---------------------------------------------------------------------------
# Names

_GLUED_DIGITS = re.compile(r"^\d+[A-Z][a-z]{2,}")  # "4Quality"; not "3M" or "3SBio"
_DEPARTMENT_PREFIX = re.compile(
    r"^(?:quality\s+(?:control|assurance)|qc|qa|r\s*&\s*d|research\s+(?:and|&)\s+development|department|dept"
    r"|division|section|faculty|school|laborator(?:y|ies)\s+of|lab\s+of)\b", re.I)
_DEPARTMENT_ANYWHERE = re.compile(r"\b(?:department|dept\.?)\s+of\b|\bdivision\s+of\b|\bqc\s+lab|\bquality\s+control\b", re.I)
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")
_URL = re.compile(r"https?://|\bwww\.", re.I)
_PHONE = re.compile(r"\+?\d[\d\s().-]{7,}\d")
_ADDRESS = re.compile(
    r"\b\d{1,6}[a-z]?,?\s+(?:[a-z]+\.?\s+){0,3}(?:street|st|road|rd|avenue|ave|boulevard|blvd|lane|ln|highway|hwy"
    r"|parkway|pkwy|way|marg|nagar)\b"
    r"|\bp\.?\s*o\.?\s*box\b|\bsuite\s+\d+|\bplot\s+no\b|\bfloor\s+\d+|\b\d+(?:st|nd|rd|th)\s+floor\b", re.I)
MAX_NAME_WORDS = 8


def garbled_name_reasons(name: str | None) -> list[str]:
    """Why a company name looks garbled; [] for a plausible name.

    Drugs@FDA abbreviations ("TARO PHARM INDS") and names like "Dr. Reddy's
    Laboratories Limited" are fine.
    """
    name = re.sub(r"\s+", " ", name or "").strip()
    if not name:
        return []
    reasons = []
    if _GLUED_DIGITS.match(name):
        reasons.append(f"starts with digits glued to a word ({name.split()[0]!r})")
    stripped = re.sub(r"^[\d\W_]+", "", name)
    if _DEPARTMENT_PREFIX.match(stripped) or _DEPARTMENT_ANYWHERE.search(name):
        reasons.append("contains a department or section name")
    if _EMAIL.search(name):
        reasons.append("contains an email address")
    elif _URL.search(name):
        reasons.append("contains a web address")
    if sum(ch.isdigit() for ch in "".join(_PHONE.findall(name))) >= 8:
        reasons.append("contains a phone number")
    if len(name.split()) > MAX_NAME_WORDS:
        reasons.append(f"has {len(name.split())} words")
    if _ADDRESS.search(name):
        reasons.append("contains a street address")
    return reasons


def is_pharma_company(name: str | None) -> bool:
    """A company row that is not itself a university, hospital or agency."""
    return bool(name) and not (set(_words(name or "")) & NON_COMPANY_WORDS)


# ---------------------------------------------------------------------------
# Issues


def issue(kind: str, key: str, *, company_id=None, contact_id=None, other_company_id=None, current_value=None,
          proposed_value=None, detail: str = "", status: str = "OPEN", evidence_urls: Iterable[str] = ()) -> dict:
    return {
        "kind": kind, "company_id": company_id, "contact_id": contact_id, "other_company_id": other_company_id,
        "current_value": current_value, "proposed_value": proposed_value, "detail": detail[:1000],
        "evidence_urls": list(evidence_urls), "source": "GUARD", "status": status, "dedupe_key": "guard:" + key,
    }


def company_name(company: dict) -> str:
    return str(company.get("legal_name") or company.get("normalized_name") or "")


def domain_issue_key(company: dict) -> str:
    return f"company_domain:{company['id']}:{clean_domain(company.get('domain'))}"


def static_domain_issue(company: dict) -> dict | None:
    """Checks 1a/1b on one company: a non-company domain (auto-fix) or one that
    does not name the company (OPEN)."""
    domain = clean_domain(company.get("domain"))
    if not domain:
        return None
    kind = domain_kind(domain)
    if kind:
        return issue("COMPANY_DOMAIN", domain_issue_key(company), company_id=company["id"], current_value=domain,
                     proposed_value="", status="AUTO_FIXED",
                     detail=f"{domain} is a {kind} domain, not a company website; cleared so discovery finds the real one.")
    if str(company.get("domain_source") or "").upper() in TRUSTED_DOMAIN_SOURCES:
        return None
    if domain_names_company(domain, company_name(company)) is False:
        return issue("COMPANY_DOMAIN", domain_issue_key(company), company_id=company["id"], current_value=domain,
                     detail=f"{domain} contains none of the company's distinctive words "
                            f"({', '.join(_domain_tokens(company_name(company)))}); confirm or replace the website.")
    return None


def name_issue(company: dict) -> dict | None:
    name = company.get("legal_name") or company.get("normalized_name")
    reasons = garbled_name_reasons(name)
    if not reasons:
        return None
    return issue("COMPANY_NAME", f"company_name:{company['id']}:{name}", company_id=company["id"], current_value=name,
                 detail="Company name " + "; ".join(reasons) + ". Find the registered name.")


def country_issue(company: dict) -> dict | None:
    if company.get("country") or not company.get("domain"):
        return None
    country = country_from_domain(company["domain"])
    if not country:
        return None
    return issue("COMPANY_COUNTRY", f"company_country:{company['id']}:{country}", company_id=company["id"],
                 current_value=None, proposed_value=country, status="PROPOSED",
                 detail=f"No country on record; the website {clean_domain(company['domain'])} has the {country} ending.")


def _name_key(name: str) -> frozenset[str]:
    """Every non-generic word, short ones included ("SK Chemicals" != "JB Chemicals"),
    Roman numerals and one-letter unit marks dropped ("HETERO LABS LTD VI" = "HETERO LABS").
    Empty when only industry words are left, so "X Chemicals" never matches "Y Chemicals" on that word alone."""
    words = [w for w in _words(re.sub(r"\([^)]*\)", " ", name or "")) if w not in _GENERIC_COMPANY_WORDS]
    words = [w for w in words if not re.fullmatch(r"[ivx]+|[a-z]", w)]
    if not words or all(w in INDUSTRY_WORDS for w in words):
        return frozenset()
    return frozenset(words)


def duplicate_issues(companies: Iterable[dict], weights: dict[str, int], relevant: set[str] | None = None) -> list[dict]:
    """Live companies sharing a website or the same set of distinctive words.

    The smaller row (fewer opportunities and contacts) is proposed for merging
    into the bigger one. A parent and a subsidiary with other words ("Apotex
    Corp", "Apotex Pharmachem") are not the same set, so they are not flagged.
    """
    groups: dict[tuple, list[dict]] = defaultdict(list)
    for company in companies:
        if company.get("merged_into_company_id"):
            continue
        domain = clean_domain(company.get("domain"))
        if domain and not domain_kind(domain):
            groups[("domain", domain)].append(company)
        tokens = _name_key(company_name(company))
        if tokens:
            groups[("name", tokens)].append(company)
    pairs: dict[tuple[str, str], dict] = {}
    for (basis, value), rows in groups.items():
        if len(rows) < 2:
            continue
        rows = sorted(rows, key=lambda row: (-weights.get(str(row["id"]), 0), str(row["id"])))
        keep = rows[0]
        for row in rows[1:]:
            pair = tuple(sorted((str(row["id"]), str(keep["id"]))))
            if pair in pairs or (relevant is not None and not ({str(row["id"]), str(keep["id"])} & relevant)):
                continue
            why = (f"same website {value}" if basis == "domain"
                   else f"same distinctive words ({', '.join(sorted(value))})")
            pairs[pair] = issue("DUPLICATE_COMPANY", f"duplicate_company:{pair[0]}:{pair[1]}", company_id=row["id"],
                                other_company_id=keep["id"], current_value=company_name(row),
                                detail=f"'{company_name(row)}' and '{company_name(keep)}' look like one company ({why}); "
                                       f"merge the smaller row into the one with more opportunities and contacts.")
    return list(pairs.values())


def email_domain(email: str | None) -> str:
    email = (email or "").strip().lower()
    return email.rsplit("@", 1)[-1] if "@" in email else ""


def contact_issue(contact: dict, company: dict, affiliations: list[str]) -> dict | None:
    """Checks 5 and 6 on one visible contact. No person names go in the detail."""
    email = (contact.get("primary_email") or "").strip().lower()
    domain = email_domain(email)
    if not domain:
        return None
    name = company_name(company)
    kind = domain_kind(domain)
    if kind in {"academic", "government"} and is_pharma_company(name) \
            and not any(company_match(affiliation, name) for affiliation in affiliations):
        return issue("CONTACT_WRONG_COMPANY", f"contact_wrong_company:{contact['id']}:{company['id']}",
                     company_id=company["id"], contact_id=contact["id"], current_value=email,
                     detail=f"Email is at {domain} ({kind}) and no source affiliation names the company; "
                            f"likely a researcher attached to the wrong company.")
    if str(contact.get("email_status") or "").upper() == "VERIFIED_PUBLIC":
        return None
    if same_site(domain, company.get("domain")) or domain_names_company(domain, name) is not False:
        return None
    return issue("CONTACT_EMAIL", f"contact_email:{contact['id']}:{email}", company_id=company["id"],
                 contact_id=contact["id"], current_value=email, proposed_value="",
                 detail=f"Unverified email at {domain}, which is neither the company website "
                        f"({clean_domain(company.get('domain')) or 'none on record'}) nor names the company; proposed to clear it.")


def stale_reason(row: dict, companies: dict[str, dict], contacts: dict[str, dict] | None) -> str | None:
    """Why a guard issue no longer applies (the value it was about changed), or None."""
    kind = row.get("kind")
    company = companies.get(str(row.get("company_id"))) if row.get("company_id") else None
    if kind in {"COMPANY_NAME", "COMPANY_DOMAIN", "COMPANY_COUNTRY", "DUPLICATE_COMPANY"} and company is None:
        return "company merged or removed"
    if kind == "COMPANY_DOMAIN" and clean_domain(company.get("domain")) != clean_domain(row.get("current_value")):
        return "website changed"
    if kind == "COMPANY_NAME" and (company.get("legal_name") or company.get("normalized_name")) != row.get("current_value"):
        return "name changed"
    if kind == "COMPANY_COUNTRY" and company.get("country"):
        return "country set"
    if kind == "DUPLICATE_COMPANY" and str(row.get("other_company_id")) not in companies:
        return "other company merged or removed"
    if kind in {"CONTACT_WRONG_COMPANY", "CONTACT_EMAIL"} and contacts is not None:
        contact = contacts.get(str(row.get("contact_id")))
        if contact is None:
            return "contact hidden or merged"
        if kind == "CONTACT_EMAIL" and (contact.get("primary_email") or "").strip().lower() != (row.get("current_value") or ""):
            return "email changed"
        if kind == "CONTACT_WRONG_COMPANY" and str(contact.get("company_id")) != str(row.get("company_id")):
            return "contact moved"
    return None


# ---------------------------------------------------------------------------
# Run


def _when(value: Any) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc)


class _Writer:
    """Inserts issues once per dedupe key and applies the safe ones."""

    def __init__(self, client, existing: list[dict], now: datetime):
        self.client, self.now = client, now
        self.live = {row["dedupe_key"]: row for row in existing if row.get("status") in LIVE_STATUSES and row.get("dedupe_key")}
        self.raised: Counter = Counter()
        self.auto_fixed: Counter = Counter()
        self.errors: list[str] = []

    def blocked(self, key: str) -> bool:
        return self.live.get(key, {}).get("status") == "DISMISSED"

    def raise_issue(self, row: dict) -> dict | None:
        """Insert as OPEN/PROPOSED; an AUTO_FIXED row is inserted OPEN and applied."""
        key = row["dedupe_key"]
        existing = self.live.get(key)
        if existing and (row["status"] != "AUTO_FIXED" or existing.get("status") == "DISMISSED"):
            return None
        try:
            if existing:  # an open issue for the same value: record the fix on it
                self.client.table("data_issues").update({"proposed_value": row["proposed_value"], "detail": row["detail"],
                                                         "updated_at": self.now.isoformat()}).eq("id", existing["id"]).execute()
                issue_id = existing["id"]
            else:
                insert = {**row, "status": "OPEN" if row["status"] == "AUTO_FIXED" else row["status"]}
                data = getattr(self.client.table("data_issues").insert(insert).execute(), "data", None) or []
                issue_id = data[0]["id"] if data else None
                stored = {**insert, "id": issue_id}
                self.live[key] = stored
                if row["status"] != "AUTO_FIXED":
                    self.raised[row["kind"]] += 1
                    return stored
            if not issue_id:
                raise RuntimeError("insert returned no id")
            self.apply(issue_id)
            self.live.pop(key, None)
            self.auto_fixed[row["kind"]] += 1
            return {**row, "id": issue_id}
        except Exception as error:  # one bad write must not stop the guard
            self.errors.append(f"{row['kind']} {key}: {error}"[:300])
            return None

    def apply(self, issue_id: str) -> None:
        self.client.rpc("apply_data_issue", {"p_id": issue_id, "p_by": GUARD, "p_status": "AUTO_FIXED"}).execute()


def _write_company(client, company_id: str, values: dict, errors: list[str]) -> None:
    try:
        client.table("companies").update(values).eq("id", company_id).execute()
    except Exception as error:
        errors.append(f"companies {company_id}: {error}"[:300])


def run_data_quality(client, http=None, now: datetime | None = None, out_dir: Path | str | None = None, *,
                     user_agent: str = "impurity-lead-engine", pause: float = 1.0,
                     recheck_limit: int = RECHECK_PER_RUN, proposal_limit: int = PROPOSALS_PER_RUN) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    company_cols = "id,legal_name,normalized_name,domain,domain_source,domain_checked_at,country,merged_into_company_id"
    companies = {str(row["id"]): row for row in _paged(lambda: client.table("companies").select(company_cols).order("id"))
                 if not row.get("merged_into_company_id")}
    qualified = [cid for cid in qualified_companies(client) if cid in companies]
    issues = _paged(lambda: client.table("data_issues").select(
        "id,kind,status,source,proposed_by,company_id,contact_id,other_company_id,current_value,proposed_value,dedupe_key,created_at,resolved_at"
    ).order("created_at"))
    contacts = {str(row["id"]): row for row in _paged(lambda: client.table("contacts").select(
        "id,company_id,primary_email,email_status").is_("merged_into_contact_id", "null").is_("hidden_reason", "null").order("id"))}
    opportunities = _paged(lambda: client.table("opportunities").select("company_id,score").order("id"))

    writer = _Writer(client, issues, now)
    summary: dict[str, Any] = {"companies_checked": len(qualified), "rechecked": 0, "recheck_blocked": 0,
                               "instinct_applied": 0, "stale_closed": 0}

    # Close guard issues whose value has since changed (fixed elsewhere).
    for row in issues:
        guard_owned = row.get("source") == "GUARD" and (
            row.get("status") == "OPEN" or (row.get("status") == "PROPOSED" and not row.get("proposed_by")))
        reason = stale_reason(row, companies, contacts) if guard_owned else None
        if not reason:
            continue
        try:
            client.table("data_issues").update({"status": "FIXED", "resolved_at": now.isoformat(), "resolved_by": f"{GUARD}: {reason}",
                                                "updated_at": now.isoformat()}).eq("id", row["id"]).execute()
            writer.live.pop(row.get("dedupe_key"), None)
            row["status"] = "FIXED"
            summary["stale_closed"] += 1
        except Exception as error:
            writer.errors.append(f"stale {row.get('id')}: {error}"[:300])

    owns_http = http is None
    if owns_http:
        import httpx
        http = httpx.Client(timeout=10, follow_redirects=True)
    try:
        # 1d. A website Instinct proposed, confirmed by the homepage check, is applied.
        proposals = [row for row in issues if row.get("kind") == "COMPANY_DOMAIN" and row.get("status") == "PROPOSED"
                     and (row.get("source") == "INSTINCT" or row.get("proposed_by") == "instinct")
                     and clean_domain(row.get("proposed_value")) and str(row.get("company_id")) in companies]
        for row in proposals[:proposal_limit]:
            company = companies[str(row["company_id"])]
            check = check_domain(http, clean_domain(row["proposed_value"]), company_name(company), user_agent)
            if pause:
                time.sleep(pause)
            if check.status != "VERIFIED":
                continue
            try:
                writer.apply(row["id"])
                writer.live.pop(row.get("dedupe_key"), None)
                company.update(domain=clean_domain(row["proposed_value"]), domain_source="AGENT", domain_checked_at=now.isoformat())
                writer.auto_fixed["COMPANY_DOMAIN"] += 1
                summary["instinct_applied"] += 1
            except Exception as error:
                writer.errors.append(f"apply {row['id']}: {error}"[:300])

        # 1a. Non-company domains are cleared at once.
        for cid in qualified:
            found = static_domain_issue(companies[cid])
            if found and found["status"] == "AUTO_FIXED" and writer.raise_issue(found):
                companies[cid].update(domain=None, domain_source=None, domain_checked_at=None)

        # 1c. Automatically found websites are re-fetched every 30 days.
        recheck_before = now - timedelta(days=RECHECK_DAYS)
        due = [companies[cid] for cid in qualified
               if companies[cid].get("domain")
               and str(companies[cid].get("domain_source") or "LEGACY").upper() in {"AUTO_DISCOVERED", "LEGACY"}
               and not writer.blocked("guard:" + domain_issue_key(companies[cid]))
               and ((_when(companies[cid].get("domain_checked_at")) or datetime.min.replace(tzinfo=timezone.utc)) <= recheck_before)]
        due.sort(key=lambda row: (_when(row.get("domain_checked_at")) or datetime.min.replace(tzinfo=timezone.utc), str(row["id"])))
        verified: set[str] = set()
        for company in due[:recheck_limit]:
            domain = clean_domain(company["domain"])
            check = check_domain(http, domain, company_name(company), user_agent)
            if pause:
                time.sleep(pause)
            summary["rechecked"] += 1
            source = str(company.get("domain_source") or "LEGACY").upper()
            if check.status == "FAILED":
                # Only clear on unmistakable evidence (a parked domain or an online shop).
                # A weak homepage is often a script-rendered site with little text
                # (cipla.com, novonordisk.com), so everything else is left for review.
                hard = check.reason in HARD_FAILURES
                why = {"parked": "is a parked domain", "shop": "is an online shop", "not_industry": "is not a pharma company's site",
                       "host_mismatch": "redirects to a host without the company's name",
                       "title_mismatch": "does not name the company in its title"}.get(check.reason, check.reason)
                found = issue("COMPANY_DOMAIN", domain_issue_key(company), company_id=company["id"], current_value=domain,
                              proposed_value="" if hard else None, status="AUTO_FIXED" if hard else "OPEN",
                              evidence_urls=[f"https://{domain}/"],
                              detail=f"The homepage of {domain} answered but {why}" +
                                     ("; cleared so discovery looks again." if hard else "; confirm or replace the website."))
                if writer.raise_issue(found) and hard:
                    company.update(domain=None, domain_source=None, domain_checked_at=None)
                    continue
            elif check.status == "VERIFIED":
                verified.add(str(company["id"]))
            else:
                summary["recheck_blocked"] += check.status == "BLOCKED"
            # Verified, blocked or raised: wait another 30 days.
            company["domain_checked_at"] = now.isoformat()
            _write_company(client, company["id"], {"domain_checked_at": now.isoformat()}, writer.errors)
    finally:
        if owns_http:
            http.close()

    # 1b, 2, 3. Pattern checks on what is left.
    for cid in qualified:
        company = companies[cid]
        if cid not in verified:
            found = static_domain_issue(company)
            if found and found["status"] == "OPEN":
                writer.raise_issue(found)
        found = name_issue(company)
        if found:
            writer.raise_issue(found)
        # A country is read only from a website nobody is questioning.
        suspect = company.get("domain") and writer.live.get("guard:" + domain_issue_key(company), {}).get("status") in {"OPEN", "PROPOSED"}
        found = None if suspect else country_issue(company)
        if found:
            writer.raise_issue(found)

    # 4. Duplicate companies.
    weights: Counter = Counter(str(row.get("company_id")) for row in opportunities if row.get("company_id"))
    weights.update(str(row.get("company_id")) for row in contacts.values() if row.get("company_id"))
    for found in duplicate_issues(companies.values(), weights, set(qualified)):
        writer.raise_issue(found)

    # 5, 6. Contacts at qualified companies.
    qualified_set = set(qualified)
    candidates = [row for row in contacts.values() if str(row.get("company_id")) in qualified_set and email_domain(row.get("primary_email"))]
    academic_ids = [str(row["id"]) for row in candidates if domain_kind(email_domain(row.get("primary_email"))) in {"academic", "government"}]
    affiliations: dict[str, list[str]] = defaultdict(list)
    for start in range(0, len(academic_ids), 100):
        chunk = academic_ids[start:start + 100]
        for source in _paged(lambda: client.table("contact_sources").select("contact_id,extraction_json").in_("contact_id", chunk).order("id")):
            value = (source.get("extraction_json") or {}).get("affiliation")
            if value:
                affiliations[str(source["contact_id"])].append(str(value))
    for row in candidates:
        found = contact_issue(row, companies[str(row["company_id"])], affiliations.get(str(row["id"]), []))
        if found:
            writer.raise_issue(found)

    summary.update(raised=dict(writer.raised), auto_fixed=dict(writer.auto_fixed), errors=writer.errors)
    if out_dir is not None:
        final = _paged(lambda: client.table("data_issues").select(
            "id,kind,status,source,company_id,detail,created_at,resolved_at").order("created_at"))
        scores: dict[str, float] = {}
        for row in opportunities:
            cid = str(row.get("company_id"))
            scores[cid] = max(scores.get(cid, 0), float(row.get("score") or 0))
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / "README.md").write_text(build_report(final, companies, scores, summary, now))
    return summary


# ---------------------------------------------------------------------------
# Report (the repository is public: companies only, never person names or emails)


def _cell(text: Any, limit: int = 160) -> str:
    text = re.sub(r"\s+", " ", str(text or "")).replace("|", "\\|").strip()
    return text if len(text) <= limit else text[:limit - 1] + "…"


def build_report(issues: list[dict], companies: dict[str, dict], scores: dict[str, float],
                 summary: dict[str, Any], now: datetime) -> str:
    today = now.date()
    columns = ("Open", "Proposed", "Auto-fixed today", "Fixed", "Dismissed")
    counts: dict[str, Counter] = defaultdict(Counter)
    for row in issues:
        status = row.get("status")
        column = {"OPEN": "Open", "PROPOSED": "Proposed", "FIXED": "Fixed", "DISMISSED": "Dismissed"}.get(status)
        if status == "AUTO_FIXED" and (_when(row.get("resolved_at")) or _when(row.get("created_at")) or now).date() == today:
            column = "Auto-fixed today"
        if column:
            counts[row.get("kind") or "OTHER"][column] += 1
    lines = [
        "# Data quality",
        "",
        f"Updated {now.strftime('%Y-%m-%d %H:%M')} UTC by the daily guard (`scripts/data_quality.py`).",
        "",
        "The guard checks company websites, names, countries, duplicate companies and contacts every day. "
        "Safe fixes it applies itself (auto-fixed, each one recorded with the value it replaced); the rest are open "
        "for Instinct to research and for the team to approve on the Research page. A dismissed issue is never raised again.",
        "",
        "## This run",
        "",
        f"- Companies with qualified opportunities checked: {summary.get('companies_checked', 0)}",
        f"- Websites re-fetched: {summary.get('rechecked', 0)} ({summary.get('recheck_blocked', 0)} could not be fetched and were left alone)",
        f"- Websites proposed by Instinct and confirmed by the homepage check: {summary.get('instinct_applied', 0)}",
        f"- New issues raised: {sum((summary.get('raised') or {}).values())}",
        f"- Auto-fixed: {sum((summary.get('auto_fixed') or {}).values())}",
        f"- Issues closed because the value had already changed: {summary.get('stale_closed', 0)}",
        f"- Write errors: {len(summary.get('errors') or [])}",
        "",
        "## Issues by kind",
        "",
        "| Kind | " + " | ".join(columns) + " |",
        "|---|" + "---:|" * len(columns),
    ]
    for kind in KINDS:
        if kind in counts or kind != "OTHER":
            lines.append(f"| {kind} | " + " | ".join(str(counts[kind][column]) for column in columns) + " |")
    open_rows = [row for row in issues if row.get("status") == "OPEN"]
    open_rows.sort(key=lambda row: (-scores.get(str(row.get("company_id")), 0), str(row.get("created_at") or "")))
    lines += ["", "## Top open issues", ""]
    if not open_rows:
        lines.append("No open issues.")
    else:
        lines += ["| Company | Kind | Detail |", "|---|---|---|"]
        for row in open_rows[:20]:
            company = companies.get(str(row.get("company_id"))) or {}
            # Only the guard's own details are known to carry no person names.
            detail = row.get("detail") if row.get("source") == "GUARD" else "Reported by " + str(row.get("source") or "").lower()
            lines.append(f"| {_cell(company_name(company) or '—', 60)} | {row.get('kind')} | {_cell(detail)} |")
        if len(open_rows) > 20:
            lines.append(f"\n{len(open_rows) - 20} more open issues on the Research page.")
    return "\n".join(lines) + "\n"
