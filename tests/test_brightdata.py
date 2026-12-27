import json
from datetime import datetime, timezone
from types import SimpleNamespace

import httpx
import pytest

from impurity_leads.brightdata import (BrightData, BrightDataError, company_agrees, run_brightdata_trial,
                                        title_agrees, to_profile_data)

NOW = datetime(2026, 12, 27, 6, 0, tzinfo=timezone.utc)


class Query:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.n = db, table, [], None
        self.not_ = SimpleNamespace(is_=lambda col, _v: self._add(lambda r: r.get(col) is not None))

    def _add(self, f):
        self.filters.append(f)
        return self

    def select(self, *_a, **_k): return self
    def order(self, *_a, **_k): return self
    def limit(self, n): self.n = n; return self
    def eq(self, col, v): return self._add(lambda r: r.get(col) == v)
    def in_(self, col, vs): return self._add(lambda r: r.get(col) in set(vs))
    def is_(self, col, _v): return self._add(lambda r: r.get(col) is None)
    def ilike(self, col, pattern): return self._add(lambda r: pattern.strip('%').lower() in (r.get(col) or '').lower())

    def execute(self):
        rows = [r for r in self.db.tables.setdefault(self.table, []) if all(f(r) for f in self.filters)]
        return SimpleNamespace(data=rows[: self.n] if self.n else rows)

    def insert(self, row):
        def execute():
            stored = {"status": "PENDING", "created_at": NOW.isoformat(), **row,
                      "id": f"{self.table}-{len(self.db.tables.setdefault(self.table, [])) + 1}"}
            self.db.tables[self.table].append(stored)
            return SimpleNamespace(data=[stored])
        return SimpleNamespace(execute=execute)

    def update(self, values):
        return SimpleNamespace(eq=lambda col, v: SimpleNamespace(execute=lambda: [r.update(values) for r in self.db.tables[self.table] if r.get(col) == v]))


class DB:
    def __init__(self, tables): self.tables = tables
    def table(self, name): return Query(self, name)


RECORD = {
    "input": {"url": "https://www.linkedin.com/in/gregory-ott-ab862415/"}, "name": "Gregory Ott",
    "position": "Sr. Director, Medicinal and Pharmaceutical Chemistry", "current_company": {"name": "Teva Pharmaceuticals"},
    "about": "Medicinal chemist.", "city": "West Chester, PA",
    "experience": [{"company": "Teva Pharmaceuticals", "positions": [
        {"title": "Sr. Director, Medicinal and Pharmaceutical Chemistry", "start_date": "2018"},
        {"title": "Director", "start_date": "2014", "end_date": "2018"}]},
        {"company": "Auspex", "title": "Principal Scientist", "start_date": "2010", "end_date": "2014"}],
    "education": [{"title": "University of Pennsylvania", "degree": "PhD", "field": "Chemistry", "end_year": 2005}],
    "certifications": None, "languages": [],
}


def fake_api(records, statuses=("running", "ready"), snapshot_codes=(200,)):
    calls, statuses, snapshot_codes = [], list(statuses), list(snapshot_codes)

    def handler(request: httpx.Request):
        calls.append((request.method, request.url.path))
        assert request.headers["Authorization"] == "Bearer k"
        if request.url.path.endswith("/trigger"):
            assert request.url.params["dataset_id"] == "gd_l1viktl72bvl7bjuj0"
            assert len(json.loads(request.content)) == len(records)
            return httpx.Response(200, json={"snapshot_id": "s_1"})
        if "/progress/" in request.url.path:
            return httpx.Response(200, json={"status": statuses.pop(0) if len(statuses) > 1 else statuses[0]})
        code = snapshot_codes.pop(0) if len(snapshot_codes) > 1 else snapshot_codes[0]
        return httpx.Response(code, json=records if code == 200 else {"status": "building"})

    return BrightData("k", httpx.Client(transport=httpx.MockTransport(handler)), sleep=lambda _s: None), calls


def test_client_triggers_waits_and_downloads():
    api, calls = fake_api([RECORD], statuses=("starting", "running", "ready"), snapshot_codes=(202, 200))
    assert api.profiles([RECORD["input"]["url"]]) == [RECORD]
    assert [c[1].split("/")[-1] if "progress" not in c[1] else "progress" for c in calls] == ["trigger", "progress", "progress", "progress", "s_1", "s_1"]


def test_client_reports_a_refused_key_and_a_failed_collection():
    bad = BrightData("k", httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(401))), sleep=lambda _s: None)
    with pytest.raises(BrightDataError, match="refused"):
        bad.profiles(["https://www.linkedin.com/in/x"])
    api, _ = fake_api([RECORD], statuses=("failed",))
    with pytest.raises(BrightDataError, match="failed"):
        api.profiles([RECORD["input"]["url"]])
    with pytest.raises(BrightDataError, match="not set"):
        BrightData("")


def test_profile_mapping_expands_roles_and_keeps_unknowns_empty():
    data = to_profile_data(RECORD)
    assert [(e["company"], e["title"]) for e in data["experience"]] == [
        ("Teva Pharmaceuticals", "Sr. Director, Medicinal and Pharmaceutical Chemistry"), ("Teva Pharmaceuticals", "Director"),
        ("Auspex", "Principal Scientist")]
    assert data["education"] == [{"institution": "University of Pennsylvania", "degree": "PhD", "field": "Chemistry", "start": None, "end": "2005"}]
    assert data["current_company"] == "Teva Pharmaceuticals" and data["certifications"] == [] and data["languages"] == []


def test_agreement_checks():
    assert title_agrees("Sr. Director, Medicinal and Pharmaceutical Chemistry", "Senior Director Medicinal Chemistry")
    assert title_agrees("Head of QC", "Chief Financial Officer") is False
    assert title_agrees(None, "x") is None
    assert company_agrees("Teva Pharmaceuticals USA", "Teva Pharmaceuticals") and company_agrees("Teva Pharmaceuticals USA", "Pfizer") is False


def test_trial_counts_fields_and_agreement_and_stores_raw_profiles(tmp_path):
    db = DB({
        "contacts": [
            {"id": "c1", "company_id": "teva", "display_name": "Gregory R Ott", "title": "Sr. Director, Medicinal and Pharmaceutical Chemistry",
             "profile_url": "https://www.linkedin.com/in/gregory-ott-ab862415", "hidden_reason": None, "merged_into_contact_id": None},
            {"id": "c2", "company_id": "teva", "display_name": "Gone Person", "title": "Chemist",
             "profile_url": "https://linkedin.com/in/gone", "hidden_reason": None, "merged_into_contact_id": None},
            {"id": "c3", "company_id": "teva", "display_name": "Hidden", "title": "x", "profile_url": "https://linkedin.com/in/h",
             "hidden_reason": "wrong_company", "merged_into_contact_id": None},
        ],
        "companies": [{"id": "teva", "legal_name": "Teva Pharmaceuticals USA"}],
        "agent_raw_profiles": [],
    })
    gone = {"input": {"url": "https://linkedin.com/in/gone"}, "error": "Profile not found", "error_code": "dead_page"}
    api, _ = fake_api([RECORD, gone])
    summary = run_brightdata_trial(db, api, limit=20, out_dir=tmp_path, now=NOW)
    assert summary["asked"] == 2 and summary["returned"] == 1 and summary["errors"] == 1
    assert summary["fields"]["experience"] == 1 and summary["fields"]["certifications"] == 0
    assert (summary["title_agrees"], summary["company_agrees"]) == (1, 1)
    stored = db.tables["agent_raw_profiles"]
    assert len(stored) == 1 and stored[0]["collection_method"] == "LICENSED_DATA" and stored[0]["identity_key"] == "contact:c1"
    report = (tmp_path / "README.md").read_text()
    assert "Gregory" not in report and "Returned: 1 of 2 (50%)" in report
    # Same data again: no new version.
    api, _ = fake_api([RECORD, gone])
    assert run_brightdata_trial(db, api, limit=20, now=NOW)["stored"] == {"DUPLICATE": 1}


def test_buyer_roles():
    from impurity_leads.brightdata import is_buyer
    assert is_buyer({"title": "Principal Scientist, Process Chemistry"}) and is_buyer({"title": "Head of QC"})
    assert not is_buyer({"title": "President and CEO"}) and not is_buyer({"title": "Chief Digital and Technology Officer"})
    assert not is_buyer({"title": "Director, Business Development"})


def test_monthly_flags_moves_proposes_education_and_about_and_skips_repeats(tmp_path):
    from impurity_leads.brightdata import run_brightdata_monthly

    def person(cid, title, url):
        return {"id": cid, "company_id": "teva", "display_name": f"P {cid}", "title": title, "department": None,
                "profile_url": url, "primary_email": None, "hidden_reason": None, "merged_into_contact_id": None}

    moved = {**RECORD, "input": {"url": "https://linkedin.com/in/moved"}, "current_company": {"name": "Pfizer"}}
    db = DB({
        "contacts": [person("c1", "Sr. Director, Medicinal and Pharmaceutical Chemistry", RECORD["input"]["url"]),
                     person("c2", "QC Manager", "https://linkedin.com/in/moved"),
                     person("c3", "Chief Financial Officer", "https://linkedin.com/in/cfo"),
                     person("c4", "Analytical Chemist", "https://linkedin.com/in/pending")],
        "companies": [{"id": "teva", "legal_name": "Teva Pharmaceuticals USA"}],
        "agent_raw_profiles": [], "contact_education": [],
        "agent_submissions": [{"id": "s0", "kind": "PROFILE", "status": "PENDING", "contact_id": "c4", "payload": {}, "created_at": NOW.isoformat()}],
    })
    api, calls = fake_api([RECORD, moved])
    summary = run_brightdata_monthly(db, api, out_dir=tmp_path, now=NOW)
    assert summary["buyers_with_linkedin"] == 3 and summary["fetched"] == 2 and summary["skipped_pending_or_recent"] == 1
    assert summary["outcomes"] == {"MOVED": 1, "PROPOSED": 1, "NOTHING_NEW": 0}
    subs = {s["contact_id"]: s for s in db.tables["agent_submissions"] if s["id"] != "s0"}
    assert subs["c2"]["payload"]["flag"] == "LEFT_COMPANY" and subs["c2"]["payload"]["new_company"] == "Pfizer" and "Pfizer" in subs["c2"]["payload"]["reason"]
    p1 = subs["c1"]["payload"]
    assert p1["education"][0]["institution"] == "University of Pennsylvania" and p1["reason"].startswith("About")
    assert p1["source"] == "BRIGHT_DATA" and subs["c1"]["key_id"] is None and len(db.tables["agent_raw_profiles"]) == 2
    report = (tmp_path / "monthly.md").read_text()
    assert "P c1" not in report and "Possible moves flagged (different current company): 1" in report
    # A second run this month spends nothing and proposes nothing again.
    api, calls = fake_api([RECORD, moved])
    again = run_brightdata_monthly(db, api, now=NOW)
    assert again["fetched"] == 0 and again["reused"] == 0 and calls == []


def test_monthly_reuses_this_months_trial_profiles_without_credits():
    from impurity_leads.brightdata import run_brightdata_monthly
    db = DB({
        "contacts": [{"id": "c1", "company_id": "teva", "display_name": "X", "title": "Head of Quality Control", "department": None,
                      "profile_url": RECORD["input"]["url"], "primary_email": None, "hidden_reason": None, "merged_into_contact_id": None}],
        "companies": [{"id": "teva", "legal_name": "Teva Pharmaceuticals USA"}],
        "agent_raw_profiles": [{"contact_id": "c1", "collection_method": "LICENSED_DATA", "is_latest": True,
                                "collected_at": NOW.isoformat(), "raw_source_data": RECORD}],
        "contact_education": [{"contact_id": "c1"}], "agent_submissions": [],
    })
    api, calls = fake_api([])
    summary = run_brightdata_monthly(db, api, now=NOW)
    assert calls == [] and summary["reused"] == 1 and summary["outcomes"]["PROPOSED"] == 1
    payload = db.tables["agent_submissions"][0]["payload"]
    assert "education" not in payload and payload["reason"].startswith("About")
