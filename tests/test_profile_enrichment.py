from __future__ import annotations

import importlib.util
from datetime import datetime, timezone
from pathlib import Path

import pytest

from impurity_leads.profile_enrichment import (
    Budgeted, BudgetExhausted, choose_author, authors_from_works, fold_name, name_score, plan_contact, searchable,
    theme_rows, work_rows, orcid_position_rows, orcid_education_rows, openalex_position_rows,
)


def author(aid, name, institutions=(), *, orcid=None, works=5, topics=(), years=(2020, 2022), alternatives=()):
    return {
        "id": f"https://openalex.org/{aid}", "display_name": name, "display_name_alternatives": list(alternatives),
        "orcid": f"https://orcid.org/{orcid}" if orcid else None, "works_count": works,
        "affiliations": [{"institution": {"display_name": inst}, "years": list(years)} for inst in institutions],
        "last_known_institutions": [{"display_name": inst} for inst in institutions[:1]],
        "topics": [{"display_name": topic, "count": 10 - index} for index, topic in enumerate(topics)],
    }


# --- names -------------------------------------------------------------------

def test_accents_and_honorifics_fold():
    assert fold_name("Dr. Çağla Özsöyler") == "cagla ozsoyler"
    assert name_score("Çağla Özsöyler", ["Cagla Ozsoyler"]) == 1.0


def test_initials_are_tolerated_but_weaker():
    assert name_score("Ramesh Kuril", ["R. Kuril"]) == pytest.approx(0.80)
    assert name_score("Ramesh Kuril", ["Ramesh K. Kuril"]) == pytest.approx(0.92)
    assert name_score("Ramesh Kuril", ["Rakesh Kuril"]) == 0.0


def test_unsearchable_names():
    assert not searchable("Piotr D")
    assert not searchable("Madonna")
    assert not searchable("Quality. One destination. Two paths.")
    assert searchable("Amit Patel")


# --- choosing an author ------------------------------------------------------

def test_requires_company_affiliation():
    authors = [author("A1", "Magdalena Haubner", ["University of Bayreuth"])]
    assert choose_author("Magdalena Haubner", "Ascend Laboratories, LLC", authors).status == "NO_MATCH"


def test_matches_name_and_company():
    authors = [author("A1", "Amit Patel", ["Dr. Reddy's Laboratories (India)"]), author("A2", "Amit Patel", ["Gujarat University"])]
    match = choose_author("Amit Patel", "Dr. Reddy's Laboratories Limited", authors)
    assert match.status == "MATCHED" and match.author_ids == ["A1"]


def test_split_records_of_one_person_are_merged():
    authors = [author("A1", "Ramesh Kuril", ["Glenmark Pharmaceuticals (India)"], works=3),
               author("A2", "Ramesh Kuril", ["Glenmark Pharmaceuticals (India)"], works=9)]
    match = choose_author("Ramesh Kuril", "Glenmark Pharmaceuticals Limited", authors)
    assert match.status == "MATCHED" and match.author_ids == ["A2", "A1"]


def test_different_orcids_are_ambiguous():
    authors = [author("A1", "Michael Smith", ["Gilead Sciences (United States)"], orcid="0000-0001-0000-0001"),
               author("A2", "Michael Smith", ["Gilead Sciences (United States)"], orcid="0000-0002-0000-0002")]
    assert choose_author("Michael Smith", "Gilead Sciences, Inc.", authors).status == "AMBIGUOUS"


def test_initials_only_collision_is_ambiguous():
    authors = [author("A1", "M. Smith", ["Gilead Sciences"]), author("A2", "Michael Smith", ["Gilead Sciences"])]
    assert choose_author("Michael Smith", "Gilead Sciences, Inc.", authors).status == "AMBIGUOUS"


def test_authors_from_company_papers():
    works = [{"authorships": [
        {"raw_author_name": "Kunta Amarnath", "author": {"id": "https://openalex.org/A9", "display_name": "Amarnath Kunta"},
         "raw_affiliation_strings": ["Granules India Ltd, Hyderabad"]},
        {"raw_author_name": "A. Kunta", "author": {"id": "https://openalex.org/A8", "display_name": "A. Kunta"},
         "raw_affiliation_strings": ["Osmania University"]},
    ]}]
    assert authors_from_works("Amarnath Kunta", "GRANULES", works) == ["A9"]


# --- rows --------------------------------------------------------------------

def test_work_rows_skip_known_titles_and_are_stable():
    works = [{"id": "https://openalex.org/W1", "title": "Impurity profiling of apixaban by LC-MS", "publication_date": "2023-04-01",
              "primary_topic": {"display_name": "Pharmaceutical analysis"}, "keywords": [{"display_name": "Impurity"}]},
             {"id": "https://openalex.org/W2", "title": "Already Known Paper Title", "publication_date": "2021-01-01"}]
    rows = work_rows("c1", "Lupin", works, "s1", {fold_name("Already known paper title")})
    assert [row["title"] for row in rows] == ["Impurity profiling of apixaban by LC-MS"]
    assert rows[0]["attribution"] == "PERSON_DIRECT" and rows[0]["source_ids"] == ["s1"] and rows[0]["topic"] == "Pharmaceutical analysis"
    assert rows[0]["id"] == work_rows("c1", "Lupin", works, "s1", set())[0]["id"]


def test_theme_rows_never_replace_existing():
    rows = theme_rows("c1", author("A1", "X Y", topics=["HPLC methods", "Drug stability", "Genomics"]), "s1", {"hplc METHODS"})
    assert [row["theme"] for row in rows] == ["Drug stability", "Genomics"]


def test_affiliation_positions_describe_what_was_observed():
    rows = openalex_position_rows("c1", "co1", "Lupin Limited", author("A1", "X Y", ["Lupin (India)", "Pune University"], years=(2016, 2019)), "s1")
    lupin = next(row for row in rows if row["company_name"] == "Lupin (India)")
    assert lupin["title"] == "Published with this affiliation (2016–2019)" and lupin["company_id"] == "co1" and lupin["end_date"] is None
    assert next(row for row in rows if row["company_name"] == "Pune University")["company_id"] is None


ORCID_EMPLOYMENTS = {"last-modified-date": {"value": 1700000000000}, "affiliation-group": [{"summaries": [{"employment-summary": {
    "organization": {"name": "Lupin Limited"}, "role-title": "Senior Manager, Analytical R&D", "department-name": "ARD",
    "start-date": {"year": {"value": "2018"}, "month": {"value": "06"}}, "end-date": None}}]},
    {"summaries": [{"employment-summary": {"organization": {"name": "Cipla"}, "role-title": None,
                                           "start-date": {"year": {"value": "2012"}}, "end-date": {"year": {"value": "2018"}}}}]}]}
ORCID_EDUCATIONS = {"affiliation-group": [{"summaries": [{"education-summary": {
    "organization": {"name": "University of Mumbai"}, "role-title": "PhD", "department-name": "Chemistry",
    "start-date": {"year": {"value": "2007"}}, "end-date": {"year": {"value": "2011"}}}}]}]}


def test_orcid_rows():
    positions = orcid_position_rows("c1", ORCID_EMPLOYMENTS, "s2")
    assert positions[0]["title"] == "Senior Manager, Analytical R&D" and positions[0]["start_date"] == "2018-06-01"
    assert positions[1]["title"] == "Employment (role not stated in ORCID)" and positions[1]["end_date"] == "2018-01-01"
    education = orcid_education_rows("c1", ORCID_EDUCATIONS, "s2")
    assert education[0] | {"id": None} == {"id": None, "contact_id": "c1", "institution": "University of Mumbai", "degree": "PhD",
                                           "field": "Chemistry", "start_date": "2007-01-01", "end_date": "2011-01-01",
                                           "confidence": 0.85, "source_ids": ["s2"]}


# --- end to end with fake fetches -------------------------------------------

def fake_openalex(url):
    if "/authors?" in url:
        return {"results": [author("A1", "Abdelaziz Toumi", ["Lupin (India)"], orcid="0000-0003-1111-2222", works=12,
                                   topics=["Pharmaceutical quality"])]}
    if "/works?" in url:
        return {"results": [{"id": "https://openalex.org/W5", "title": "Forced degradation of a new API", "publication_date": "2024-02-02"}]}
    raise AssertionError(url)


def fake_orcid(url):
    return ORCID_EMPLOYMENTS if url.endswith("/employments") else ORCID_EDUCATIONS


def test_plan_contact_matched():
    plan = plan_contact({"id": "c1", "display_name": "Dr. Abdelaziz Toumi", "company_id": "co1"}, "LUPIN", fake_openalex, orcid_fetch=fake_orcid)
    assert plan.match.status == "MATCHED"
    assert [source["source_type"] for source in plan.sources] == ["Bibliographic index", "ORCID record"]
    assert len(plan.works) == 1 and len(plan.education) == 1 and len(plan.themes) == 1
    assert {row["title"] for row in plan.positions} >= {"Senior Manager, Analytical R&D"}
    assert plan.profile_url == "https://orcid.org/0000-0003-1111-2222"
    assert plan.claims[0]["claim_text"].startswith("Professional summary: 12 publications indexed by OpenAlex")
    source_ids = {source["id"] for source in plan.sources}
    assert all(set(row["source_ids"]) <= source_ids for row in plan.works + plan.positions + plan.education + plan.themes)


def test_plan_contact_no_match_leaves_a_rejected_marker_and_nothing_else():
    plan = plan_contact({"id": "c2", "display_name": "Hannah Edwards"}, "Prasco LLC", lambda url: {"results": []})
    assert plan.match.status == "NO_MATCH"
    assert [source["status"] for source in plan.sources] == ["REJECTED"]
    assert not (plan.works or plan.positions or plan.themes or plan.claims)


def test_plan_contact_skips_unsearchable_without_network():
    plan = plan_contact({"id": "c3", "display_name": "Piotr D"}, "Vertex", lambda url: pytest.fail("no fetch"))
    assert plan.match.status == "SKIPPED" and not plan.sources


def test_budget():
    calls = []
    fetch = Budgeted(lambda url, headers: calls.append((url, headers)) or {}, max_requests=1, params={"api_key": "k"}, sleep=lambda s: None)
    fetch("https://api.openalex.org/authors?search=x")
    assert calls[0][0].endswith("&api_key=k") and "User-Agent" in calls[0][1]
    with pytest.raises(BudgetExhausted):
        fetch("https://api.openalex.org/authors?search=y")


# --- contact selection in the script -----------------------------------------

def _script():
    path = Path(__file__).resolve().parents[1] / "scripts" / "backfill_profiles.py"
    spec = importlib.util.spec_from_file_location("backfill_profiles", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_select_contacts_order_and_recheck():
    module = _script()
    now = datetime(2026, 12, 27, tzinfo=timezone.utc)
    contacts = [{"id": i, "display_name": i, "company_id": "co"} for i in ("full", "linked", "plain", "recent", "old", "merged")]
    contacts[-1]["merged_into_contact_id"] = "x"
    picked = module.select_contacts(
        contacts, {"co": "Lupin"}, positions={"full": [{}]}, works={"full": [{}]}, links={"linked"},
        checks={"recent": [{"accessed_at": "2026-12-20T00:00:00+00:00"}], "old": [{"fetched_at": "2026-10-01T00:00:00+00:00"}]},
        limit=10, recheck_days=30, now=now)
    assert [row["id"] for row in picked] == ["linked", "plain", "old"]


def test_short_company_names_need_a_company_like_affiliation():
    from impurity_leads.profile_enrichment import company_match
    # One distinctive word is not enough on its own.
    assert not company_match("Cultural Heritage Agency of the Netherlands", "HERITAGE")
    assert not company_match("Heritage Science Lab Amsterdam", "HERITAGE")
    assert company_match("Heritage Pharmaceuticals (United States)", "HERITAGE")
    assert company_match("Granules India (India)", "GRANULES")
    assert company_match("Rising Pharma Holdings", "RISING")
    assert not company_match("Sun Yat-sen University", "Sun Pharmaceutical Industries Limited")
    assert company_match("Sun Pharmaceutical Industries (India)", "Sun Pharmaceutical Industries Limited")
    # Universities never count, even with every company word present.
    assert not company_match("Lupin University of Applied Sciences", "LUPIN")
    # Each ;-separated affiliation is judged on its own.
    assert company_match("University of Pune ; Lupin Limited (India)", "LUPIN")
