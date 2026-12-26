"""Fill thin Contact 360 profiles from free public scholarly records.

For a contact with no career or work history this looks the person up in
OpenAlex (free bibliographic index of authors and papers) and, when OpenAlex
links an ORCID iD, in the ORCID public API (pub.orcid.org, no key).

A match is accepted only when BOTH hold:

* the author's name is compatible with the contact's name (accents folded,
  initials tolerated), and
* one of the author's affiliations names the contact's company.

If two or more different authors pass, the contact is skipped as ambiguous.
Only what those records state is written: indexed papers, affiliation years,
ORCID employments/educations and OpenAlex research topics, each pointing at
the source it came from. Nothing is inferred or invented here.

Everything in this module is pure (network access goes through an injected
``fetch``), so it is fully unit-tested; ``scripts/backfill_profiles.py``
reads and writes Supabase.
"""
from __future__ import annotations

import time
import unicodedata
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Callable
from urllib.parse import quote, urlencode, urlparse
from uuid import NAMESPACE_URL, uuid5

from impurity_leads.contacts.normalize import normalize_person_name, person_name_compatibility
import re

from impurity_leads.molecule_discovery import ORCID_API, _orcid_date, _words, affiliation_matches, company_tokens

OPENALEX_API = "https://api.openalex.org"
SOURCE_KIND = "PROFILE_ENRICHMENT"
USER_AGENT = "impurity-lead-engine profile enrichment (public scholarly records)"
NAME_THRESHOLD = 0.8
SAME_PERSON_THRESHOLD = 0.92
MAX_WORKS = 10
MAX_THEMES = 6
MAX_SPLIT_IDS = 3

Fetch = Callable[[str], dict[str, Any]]


# ---------------------------------------------------------------------------
# Matching


def fold_name(name: str) -> str:
    """Normalised person name with accents removed ("Çağla Özsöyler" -> "cagla ozsoyler")."""
    decomposed = unicodedata.normalize("NFKD", str(name or ""))
    plain = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    plain = plain.replace("ı", "i").replace("ł", "l").replace("ø", "o").replace("đ", "d").replace("ß", "ss")
    return normalize_person_name(plain)


def searchable(name: str) -> bool:
    """A name worth searching: 2-4 words ending in a surname of 2+ letters ("Piotr D" is not)."""
    parts = fold_name(name).split()
    # More than four words is a scraped heading ("Quality. One destination. Two paths."), not a person.
    return 2 <= len(parts) <= 4 and len(parts[-1]) >= 2 and not any(ch.isdigit() for ch in name)


def name_score(contact_name: str, candidate_names: list[str]) -> float:
    contact = fold_name(contact_name)
    return max((person_name_compatibility(contact, fold_name(candidate)) for candidate in candidate_names if candidate), default=0.0)


def author_names(author: dict[str, Any]) -> list[str]:
    names = [author.get("display_name") or ""]
    names += list(author.get("display_name_alternatives") or [])
    names += list(author.get("raw_author_names") or [])
    return [str(name) for name in names if name]


def author_affiliations(author: dict[str, Any]) -> list[dict[str, Any]]:
    """[{name, years}] from an OpenAlex author's affiliations and last-known institutions."""
    rows: dict[str, dict[str, Any]] = {}
    for row in author.get("affiliations") or []:
        name = str((row.get("institution") or {}).get("display_name") or "").strip()
        if name:
            entry = rows.setdefault(name, {"name": name, "years": set()})
            entry["years"].update(int(year) for year in row.get("years") or [] if str(year).isdigit())
    for row in author.get("last_known_institutions") or []:
        name = str(row.get("display_name") or "").strip()
        if name:
            rows.setdefault(name, {"name": name, "years": set()})
    return [{"name": row["name"], "years": sorted(row["years"])} for row in rows.values()]


# Institutions that are never the employer we mean (a university or a heritage
# agency that happens to share a word with a company name).
NON_COMPANY_WORDS = {"university", "universiteit", "universitat", "universitaet", "universidad", "universite", "universita", "universidade",
                     "college", "institute", "institut", "instituto", "istituto", "school", "academy", "museum", "hospital", "clinic",
                     "agency", "council", "foundation", "society", "ministry", "centre", "center", "faculty", "polytechnic"}
INDUSTRY_WORDS = {"pharma", "pharmaceutical", "pharmaceuticals", "laboratories", "laboratory", "labs", "ltd", "limited", "inc", "llc",
                  "gmbh", "ag", "corp", "corporation", "company", "healthcare", "therapeutics", "biosciences", "lifesciences", "plc",
                  "pvt", "bv", "nv", "spa", "kk", "industries", "biotech", "biopharma", "generics", "drugs", "chemicals"}


def company_match(affiliation: str | None, company: str) -> bool:
    """affiliation_matches, made safe for short company names.

    Each ";"-separated affiliation is checked on its own. Academic and public
    bodies never count. When the company has only one distinctive word
    ("HERITAGE", "RISING", "SUN"), that word alone is not enough: the
    affiliation must also read like a company (an industry word) or start
    with that word in a short name ("Granules India (India)").
    """
    tokens = company_tokens(company)
    for segment in re.split(r"[;|]", affiliation or ""):
        if not affiliation_matches(segment, company):
            continue
        words = _words(segment)
        if set(words) & NON_COMPANY_WORDS:
            continue
        if len(tokens) == 1 and not (set(words) & INDUSTRY_WORDS) and not (words and words[0] == tokens[0] and len(words) <= 3):
            continue
        return True
    return False


def company_affiliations(author: dict[str, Any], company: str) -> list[dict[str, Any]]:
    return [row for row in author_affiliations(author) if company_match(row["name"], company)]


@dataclass
class Match:
    status: str  # MATCHED | AMBIGUOUS | NO_MATCH | SKIPPED
    reason: str
    author: dict[str, Any] | None = None
    author_ids: list[str] = field(default_factory=list)
    name_score: float = 0.0
    via: str | None = None


def short_id(value: str | None) -> str:
    return str(value or "").rstrip("/").rsplit("/", 1)[-1]


def choose_author(contact_name: str, company: str, authors: list[dict[str, Any]], *, via: str = "author_search") -> Match:
    """Pick the one OpenAlex author who is this contact at this company, or explain why not."""
    passing = []
    for author in authors:
        score = name_score(contact_name, author_names(author))
        if score >= NAME_THRESHOLD and company_affiliations(author, company):
            passing.append((score, author))
    if not passing:
        return Match("NO_MATCH", "no author with a compatible name affiliated with the company")
    orcids = {short_id(author.get("orcid")) for _, author in passing if author.get("orcid")}
    if len(orcids) > 1:
        return Match("AMBIGUOUS", "several authors with different ORCID iDs match")
    if len(passing) > 1 and any(score < SAME_PERSON_THRESHOLD for score, _ in passing):
        return Match("AMBIGUOUS", "several authors match only on initials")
    # OpenAlex sometimes splits one person into several author records; with the
    # same full name, the same company and no conflicting ORCID they are one person.
    passing.sort(key=lambda item: (-int(item[1].get("works_count") or 0), short_id(item[1].get("id"))))
    primary = passing[0][1]
    ids = [short_id(author.get("id")) for _, author in passing][:MAX_SPLIT_IDS]
    return Match("MATCHED", f"name and company affiliation match ({len(passing)} author record(s))", primary, ids,
                 max(score for score, _ in passing), via)


def authors_from_works(contact_name: str, company: str, works: list[dict[str, Any]]) -> list[str]:
    """Author ids on company-affiliated papers whose by-line name is the contact's."""
    counts: dict[str, int] = {}
    for work in works:
        for authorship in work.get("authorships") or []:
            names = [authorship.get("raw_author_name") or "", (authorship.get("author") or {}).get("display_name") or ""]
            affiliations = " ; ".join(authorship.get("raw_affiliation_strings") or [])
            affiliations += " ; " + " ; ".join(str(inst.get("display_name") or "") for inst in authorship.get("institutions") or [])
            author_id = short_id((authorship.get("author") or {}).get("id"))
            if author_id and name_score(contact_name, names) >= NAME_THRESHOLD and company_match(affiliations, company):
                counts[author_id] = counts.get(author_id, 0) + 1
    return [author_id for author_id, _ in sorted(counts.items(), key=lambda item: (-item[1], item[0]))][:MAX_SPLIT_IDS]


# ---------------------------------------------------------------------------
# Network (through an injected fetch)


def author_search_url(name: str) -> str:
    return f"{OPENALEX_API}/authors?{urlencode({'search': fold_name(name), 'per-page': 10})}"


def company_works_url(name: str, company: str) -> str:
    surname = fold_name(name).split()[-1]
    tokens = " ".join(company_tokens(company))
    return f"{OPENALEX_API}/works?" + urlencode({
        "filter": f"raw_author_name.search:{surname},raw_affiliation_strings.search:{tokens}",
        "per-page": 25, "select": "id,authorships",
    })


def author_url(author_id: str) -> str:
    return f"{OPENALEX_API}/authors/{quote(short_id(author_id))}"


def author_works_url(author_ids: list[str]) -> str:
    return f"{OPENALEX_API}/works?" + urlencode({
        "filter": "author.id:" + "|".join(short_id(value) for value in author_ids),
        "sort": "publication_date:desc", "per-page": MAX_WORKS,
        "select": "id,doi,title,display_name,publication_date,type,primary_topic,keywords,authorships",
    })


def find_author(contact_name: str, company: str, fetch: Fetch) -> Match:
    if not searchable(contact_name):
        return Match("SKIPPED", "name too short to search reliably")
    if not company_tokens(company):
        return Match("SKIPPED", "no distinctive company name")
    authors = list((fetch(author_search_url(contact_name)) or {}).get("results") or [])
    match = choose_author(contact_name, company, authors)
    if match.status != "NO_MATCH":
        return match
    # Industry authors are often indexed without a structured institution, so
    # fall back to papers whose by-line affiliation text names the company.
    works = list((fetch(company_works_url(contact_name, company)) or {}).get("results") or [])
    ids = authors_from_works(contact_name, company, works)
    if not ids:
        return match
    profiles = [fetch(author_url(author_id)) or {} for author_id in ids[:1]]
    primary = profiles[0] if profiles and profiles[0].get("id") else {"id": f"https://openalex.org/{ids[0]}", "display_name": contact_name}
    return Match("MATCHED", f"named on {len(works)} paper(s) with a company affiliation", primary, ids,
                 name_score(contact_name, author_names(primary)) or NAME_THRESHOLD, "company_papers")


# ---------------------------------------------------------------------------
# Rows (pure)


def _uuid(*parts: Any) -> str:
    return str(uuid5(NAMESPACE_URL, "svak:profile-enrichment:" + ":".join(str(part) for part in parts)))


def _today() -> str:
    return date.today().isoformat()


def openalex_source_row(contact_id: str, match: Match, company: str, works: list[dict[str, Any]]) -> dict[str, Any]:
    author = match.author or {}
    url = f"https://openalex.org/{short_id(author.get('id'))}"
    newest = max((str(work.get("publication_date") or "") for work in works), default="") or None
    return {
        "id": _uuid(contact_id, url), "contact_id": contact_id, "url": url,
        "title": f"OpenAlex author profile: {author.get('display_name') or ''}"[:300], "publisher": "OpenAlex",
        "source_type": "Bibliographic index", "source_date": newest, "status": "USED", "evidence_strength": "MEDIUM",
        "why_used": f"OpenAlex author record whose name matches and whose affiliation names {company}.",
        "source_kind": SOURCE_KIND, "processing_status": "PROCESSED", "fetched_at": datetime.now(timezone.utc).isoformat(),
        "extraction_json": {"attribution": "PERSON_DIRECT", "openalex_ids": match.author_ids, "matched_via": match.via,
                            "match_reason": match.reason, "name_score": round(match.name_score, 3),
                            "orcid": short_id(author.get("orcid")) or None, "works_count": author.get("works_count")},
    }


def orcid_source_row(contact_id: str, orcid: str, name: str, as_of: str | None) -> dict[str, Any]:
    url = f"https://orcid.org/{orcid}"
    return {
        "id": _uuid(contact_id, url), "contact_id": contact_id, "url": url,
        "title": f"ORCID record: {name}"[:300], "publisher": "ORCID", "source_type": "ORCID record",
        "source_date": as_of, "status": "USED", "evidence_strength": "HIGH",
        "why_used": "Self-asserted ORCID record linked from the matched OpenAlex author.",
        "source_kind": SOURCE_KIND, "processing_status": "PROCESSED", "fetched_at": datetime.now(timezone.utc).isoformat(),
        "extraction_json": {"attribution": "PERSON_DIRECT", "orcid": orcid},
    }


def no_match_source_row(contact_id: str, name: str, match: Match) -> dict[str, Any]:
    """A REJECTED marker so the run knows this person was checked and when."""
    url = author_search_url(name)
    return {
        "id": _uuid(contact_id, url), "contact_id": contact_id, "url": url,
        "title": f"OpenAlex author search: {name}"[:300], "publisher": "OpenAlex", "source_type": "Bibliographic index",
        "status": "REJECTED", "rejection_reason": f"{match.status}: {match.reason}", "why_not_used": match.reason,
        "source_kind": SOURCE_KIND, "processing_status": "REJECTED", "accessed_at": datetime.now(timezone.utc).isoformat(),
        "extraction_json": {"match_status": match.status},
    }


def openalex_position_rows(contact_id: str, company_id: str | None, company: str, author: dict[str, Any], source_id: str) -> list[dict[str, Any]]:
    """Affiliation years as career entries. The title says what was observed, not a job title."""
    rows = []
    for row in author_affiliations(author):
        years = row["years"]
        if not years:
            continue
        span = f"{years[0]}" if years[0] == years[-1] else f"{years[0]}–{years[-1]}"
        at_company = affiliation_matches(row["name"], company)
        rows.append({
            "id": _uuid(contact_id, "openalex-affiliation", row["name"]), "contact_id": contact_id,
            "company_id": company_id if at_company else None, "company_name": row["name"],
            "title": f"Published with this affiliation ({span})", "department": None,
            "start_date": f"{years[0]}-01-01", "end_date": None, "date_precision": "YEAR",
            "attribution": "PERSON_DIRECT", "confidence": 0.6, "source_ids": [source_id],
        })
    return rows


def orcid_position_rows(contact_id: str, payload: dict[str, Any], source_id: str) -> list[dict[str, Any]]:
    rows = []
    for group in payload.get("affiliation-group") or []:
        for summary in group.get("summaries") or []:
            row = summary.get("employment-summary") or {}
            organisation = str((row.get("organization") or {}).get("name") or "").strip()
            if not organisation:
                continue
            start, precision = _orcid_date(row.get("start-date"))
            end, _ = _orcid_date(row.get("end-date"))
            title = str(row.get("role-title") or "").strip() or "Employment (role not stated in ORCID)"
            rows.append({
                "id": _uuid(contact_id, "orcid-employment", organisation, title, start), "contact_id": contact_id,
                "company_id": None, "company_name": organisation, "title": title[:300],
                "department": (str(row.get("department-name") or "").strip() or None),
                "start_date": start, "end_date": end, "date_precision": precision if start else None,
                "attribution": "PERSON_DIRECT", "confidence": 0.85, "source_ids": [source_id],
            })
    return rows


def orcid_education_rows(contact_id: str, payload: dict[str, Any], source_id: str) -> list[dict[str, Any]]:
    rows = []
    for group in payload.get("affiliation-group") or []:
        for summary in group.get("summaries") or []:
            row = summary.get("education-summary") or {}
            institution = str((row.get("organization") or {}).get("name") or "").strip()
            if not institution:
                continue
            start, _ = _orcid_date(row.get("start-date"))
            end, _ = _orcid_date(row.get("end-date"))
            degree = str(row.get("role-title") or "").strip() or None
            rows.append({
                "id": _uuid(contact_id, "orcid-education", institution, degree, start), "contact_id": contact_id,
                "institution": institution[:300], "degree": degree, "field": (str(row.get("department-name") or "").strip() or None),
                "start_date": start, "end_date": end, "confidence": 0.85, "source_ids": [source_id],
            })
    return rows


def _title_key(value: str) -> str:
    return " ".join(fold_name(value).split())


def work_rows(contact_id: str, company: str, works: list[dict[str, Any]], source_id: str, existing_titles: set[str]) -> list[dict[str, Any]]:
    rows, seen = [], set(existing_titles)
    for work in works:
        title = str(work.get("title") or work.get("display_name") or "").strip()
        key = _title_key(title)
        if len(title) < 8 or key in seen:
            continue
        seen.add(key)
        topic = (work.get("primary_topic") or {}).get("display_name")
        keywords = [str(item.get("display_name")) for item in work.get("keywords") or [] if item.get("display_name")][:5]
        rows.append({
            "id": _uuid(contact_id, "openalex-work", short_id(work.get("id"))), "contact_id": contact_id,
            "work_type": "PUBLICATION", "title": title[:500], "work_date": work.get("publication_date") or None,
            "person_role": "Named author", "company_context": company, "topic": topic, "molecules": [],
            "technical_themes": keywords, "attribution": "PERSON_DIRECT", "confidence": 0.8, "source_ids": [source_id],
        })
    return rows[:MAX_WORKS]


def theme_rows(contact_id: str, author: dict[str, Any], source_id: str, existing_themes: set[str]) -> list[dict[str, Any]]:
    taken = {theme.casefold() for theme in existing_themes}
    rows = []
    for topic in sorted(author.get("topics") or [], key=lambda item: -int(item.get("count") or 0)):
        theme = str(topic.get("display_name") or "").strip()
        if not theme or theme.casefold() in taken:
            continue
        taken.add(theme.casefold())
        rows.append({"contact_id": contact_id, "theme": theme, "evidence_count": max(1, int(topic.get("count") or 1)),
                     "confidence": 0.7, "source_ids": [source_id]})
        if len(rows) >= MAX_THEMES:
            break
    return rows


def summary_claim_row(contact_id: str, company: str, author: dict[str, Any], works: list[dict[str, Any]], source_id: str) -> dict[str, Any] | None:
    count = int(author.get("works_count") or len(works) or 0)
    if not count:
        return None
    years = sorted(int(str(work.get("publication_date"))[:4]) for work in works if str(work.get("publication_date") or "")[:4].isdigit())
    span = f" ({years[0]}–{years[-1]})" if years and years[0] != years[-1] else f" ({years[0]})" if years else ""
    topics = [str(topic.get("display_name")) for topic in (author.get("topics") or [])[:3] if topic.get("display_name")]
    text = (f"Professional summary: {count} publication{'s' if count != 1 else ''} indexed by OpenAlex{span}, "
            f"affiliated with {company}." + (f" Main research topics: {', '.join(topics)}." if topics else ""))
    return {"id": _uuid(contact_id, "openalex-summary"), "contact_id": contact_id, "claim_type": "PUBLICATION_PROFILE",
            "claim_text": text, "provenance": "OBSERVED", "confidence": 0.75, "source_ids": [source_id]}


# ---------------------------------------------------------------------------
# One contact, end to end (still pure: fetch is injected)


@dataclass
class Plan:
    contact_id: str
    name: str
    company: str
    match: Match
    sources: list[dict[str, Any]] = field(default_factory=list)
    positions: list[dict[str, Any]] = field(default_factory=list)
    education: list[dict[str, Any]] = field(default_factory=list)
    works: list[dict[str, Any]] = field(default_factory=list)
    themes: list[dict[str, Any]] = field(default_factory=list)
    claims: list[dict[str, Any]] = field(default_factory=list)
    profile_url: str | None = None
    errors: list[str] = field(default_factory=list)

    def summary(self) -> dict[str, Any]:
        return {"contact_id": self.contact_id, "name": self.name, "company": self.company, "status": self.match.status,
                "reason": self.match.reason, "via": self.match.via, "openalex": self.match.author_ids,
                "works": len(self.works), "positions": len(self.positions), "education": len(self.education),
                "themes": len(self.themes), "profile_url": self.profile_url, "errors": self.errors}


def plan_contact(contact: dict[str, Any], company: str, fetch: Fetch, *, existing_titles: set[str] = frozenset(),
                 existing_themes: set[str] = frozenset(), orcid_fetch: Fetch | None = None) -> Plan:
    name = str(contact.get("display_name") or "")
    contact_id = str(contact["id"])
    match = find_author(name, company, fetch)
    plan = Plan(contact_id, name, company, match)
    if match.status != "MATCHED" or not match.author:
        if match.status != "SKIPPED":
            plan.sources.append(no_match_source_row(contact_id, name, match))
        return plan
    works = list((fetch(author_works_url(match.author_ids)) or {}).get("results") or [])
    source = openalex_source_row(contact_id, match, company, works)
    plan.sources.append(source)
    plan.works = work_rows(contact_id, company, works, source["id"], set(existing_titles))
    plan.positions = openalex_position_rows(contact_id, contact.get("company_id"), company, match.author, source["id"])
    plan.themes = theme_rows(contact_id, match.author, source["id"], set(existing_themes))
    claim = summary_claim_row(contact_id, company, match.author, works, source["id"])
    plan.claims = [claim] if claim else []
    orcid = short_id(match.author.get("orcid"))
    if orcid and orcid_fetch is not None:
        try:
            employments = orcid_fetch(f"{ORCID_API}/{quote(orcid)}/employments") or {}
            educations = orcid_fetch(f"{ORCID_API}/{quote(orcid)}/educations") or {}
            modified = (employments.get("last-modified-date") or {}).get("value")
            as_of = datetime.fromtimestamp(int(modified) / 1000, tz=timezone.utc).date().isoformat() if modified else None
            orcid_source = orcid_source_row(contact_id, orcid, name, as_of)
            positions = orcid_position_rows(contact_id, employments, orcid_source["id"])
            education = orcid_education_rows(contact_id, educations, orcid_source["id"])
            if positions or education:
                plan.sources.append(orcid_source)
                plan.positions += positions
                plan.education = education
            plan.profile_url = f"https://orcid.org/{orcid}"
        except Exception as exc:  # ORCID is optional; OpenAlex facts still stand
            plan.errors.append(f"orcid:{type(exc).__name__}")
    return plan


# ---------------------------------------------------------------------------
# Politeness


class BudgetExhausted(RuntimeError):
    pass


class Budgeted:
    """Per-host delay and request cap around a JSON fetch."""

    def __init__(self, fetch: Callable[[str, dict[str, str]], dict[str, Any]], *, max_requests: int, delay_seconds: float = 0.3,
                 params: dict[str, str] | None = None, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic):
        self.fetch, self.max_requests, self.delay_seconds = fetch, max_requests, delay_seconds
        self.params, self.sleep, self.clock = params or {}, sleep, clock
        self.requests = 0
        self._last: float | None = None

    def __call__(self, url: str) -> dict[str, Any]:
        if self.requests >= self.max_requests:
            raise BudgetExhausted(urlparse(url).hostname or "")
        if self._last is not None:
            wait = self.delay_seconds - (self.clock() - self._last)
            if wait > 0:
                self.sleep(wait)
        self.requests += 1
        if self.params:
            url += ("&" if "?" in url else "?") + urlencode(self.params)
        try:
            return self.fetch(url, {"User-Agent": USER_AGENT, "Accept": "application/json"})
        finally:
            self._last = self.clock()
