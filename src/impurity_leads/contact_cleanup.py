"""Clean contacts stored before extraction rejected headings and biographies.

Older crawls stored section headings ("Board of Directors", "Key Contacts")
as people, and whole biographies as job titles. This stage applies the same
rules the extractor now uses to rows already in the database:

- a row whose name is not a person is hidden (``hidden_reason``), not deleted,
  so nothing linked to it is lost;
- a title that repeats the name or runs to a biography is cut to the title,
  or cleared when no short title can be found.

It is idempotent and runs on every daily crawl.
"""
from __future__ import annotations

import re
from typing import Any

from impurity_leads.contacts.extract import TITLE_MAX, _clean_title, _plausible_name
from impurity_leads.molecule_discovery import NON_COMPANY_WORDS, _words, company_match, company_tokens, different_firm
from impurity_leads.seed_sources import _paged


def contact_fix(row: dict[str, Any]) -> dict[str, Any] | None:
    """The update a stored contact needs, or None when it is already clean."""
    name = re.sub(r"\s+", " ", str(row.get("display_name") or "")).strip()
    if row.get("hidden_reason"):
        return None
    if not _plausible_name(name):
        return {"hidden_reason": "not_a_person"}
    title = str(row.get("title") or "").strip()
    if not title:
        return None
    needs_cleaning = len(title) > TITLE_MAX or title.casefold().startswith(name.casefold())
    if not needs_cleaning:
        return None
    # A biography's title is usually its first clause: "CEO – Lupin Manufacturing Solutions Abdel is a ...".
    if title.casefold().startswith(name.casefold()):
        title = title[len(name):].strip(" ,–—-:|")
    first_clause = re.split(r"(?<=[a-z\)])\s+(?=[A-Z][a-z]+ (?:is|has|was|joined|leads|heads|brings)\b)|[.;]\s", title, maxsplit=1)[0]
    return {"title": _clean_title(first_clause, name)}


def affiliation_fix(company: str, affiliations: list[str], email: str | None = None, email_status: str | None = None) -> dict[str, Any] | None:
    """Hide a paper author the old matcher tied to the wrong company.

    "Sun Yat-sen University" once matched Sun Pharma and "University of
    Westminster" matched Westminster Pharmaceuticals. A contact is hidden only
    when none of its affiliations passes company_match and each one is
    academic or does not name the company at all. A published (verified) work
    email at the company keeps it; a pattern guess does not.
    """
    affiliations = [a for a in affiliations if a and a.strip()]
    if not affiliations or any(company_match(a, company) for a in affiliations):
        return None
    tokens = set(company_tokens(company))
    domain = (email or "").split("@")[-1].lower() if email_status == "VERIFIED_PUBLIC" else ""
    if domain and any(token in domain for token in tokens):  # narendram@drreddys.com
        return None
    # One-word names are fully judged by company_match; a longer name may be
    # written partly ("Roche Innovation Center" for "Hoffmann-La Roche").
    for affiliation in affiliations if len(tokens) > 1 else []:
        words = set(_words(affiliation))
        if not (words & NON_COMPANY_WORDS) and words & tokens and not different_firm(affiliation, company):
            return None  # names the company and nothing academic: keep ("Roche Innovation Center")
    return {"hidden_reason": "affiliation_not_company"}


def run_contact_cleanup(client) -> dict[str, Any]:
    rows = _paged(lambda: client.table("contacts").select("id,company_id,display_name,title,primary_email,email_status,hidden_reason")
                  .is_("merged_into_contact_id", "null").order("id"))
    hidden, retitled, wrong_company = 0, 0, 0
    affiliations: dict[str, list[str]] = {}
    for source in _paged(lambda: client.table("contact_sources").select("contact_id,extraction_json").order("id")):
        value = (source.get("extraction_json") or {}).get("affiliation")
        if value:
            affiliations.setdefault(str(source["contact_id"]), []).append(str(value))
    names = {str(c["id"]): c.get("legal_name") or c.get("normalized_name") or ""
             for c in _paged(lambda: client.table("companies").select("id,legal_name,normalized_name").order("id"))}
    for row in rows:
        if not row.get("hidden_reason") and str(row["id"]) in affiliations:
            fix = affiliation_fix(names.get(str(row.get("company_id")), ""), affiliations[str(row["id"])], row.get("primary_email"), row.get("email_status"))
            if fix:
                client.table("contacts").update(fix).eq("id", row["id"]).execute()
                wrong_company += 1
                continue
        fix = contact_fix(row)
        if not fix:
            continue
        client.table("contacts").update(fix).eq("id", row["id"]).execute()
        hidden += "hidden_reason" in fix
        retitled += "title" in fix
    return {"status": "COMPLETED", "checked": len(rows), "hidden_not_a_person": hidden, "titles_cleaned": retitled, "hidden_wrong_company": wrong_company}
