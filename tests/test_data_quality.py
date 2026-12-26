from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from impurity_leads.data_quality import (
    contact_issue, country_from_domain, domain_kind, duplicate_issues, garbled_name_reasons, run_data_quality,
    static_domain_issue,
)
from impurity_leads.seed_sources import check_domain

NOW = datetime(2026, 12, 26, 3, 40, tzinfo=timezone.utc)
PHARMA = "<title>{name} | Generic medicines</title><p>Pharmaceutical products for patients</p>"


# ---------------------------------------------------------------------------
# Fakes


class FakeQuery:
    def __init__(self, client, table):
        self.client, self.table, self.filters = client, table, []

    def select(self, *_, **__):
        return self

    def order(self, *_, **__):
        return self

    def eq(self, column, value):
        self.filters.append(lambda row: row.get(column) == value)
        return self

    def gte(self, column, value):
        self.filters.append(lambda row: (row.get(column) or 0) >= value)
        return self

    def in_(self, column, values):
        values = set(values)
        self.filters.append(lambda row: row.get(column) in values)
        return self

    def is_(self, column, value):
        assert value == "null"
        self.filters.append(lambda row: row.get(column) is None)
        return self

    def _rows(self):
        return [row for row in self.client.tables.setdefault(self.table, []) if all(f(row) for f in self.filters)]

    def range(self, start, end):
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=self._rows()[start:end + 1]))

    def execute(self):
        return SimpleNamespace(data=self._rows())

    def insert(self, row):
        def execute():
            stored = {**row, "id": f"issue-{len(self.client.tables[self.table]) + 1}", "created_at": NOW.isoformat()}
            if self.table == "data_issues":
                live = {r["dedupe_key"] for r in self.client.tables[self.table] if r["status"] in ("OPEN", "PROPOSED", "DISMISSED")}
                assert stored["dedupe_key"] not in live, "duplicate live issue"
            self.client.tables[self.table].append(stored)
            return SimpleNamespace(data=[stored])
        return SimpleNamespace(execute=execute)

    def update(self, values):
        def eq(column, value):
            def execute():
                for row in self.client.tables[self.table]:
                    if row.get(column) == value:
                        row.update(values)
                self.client.updates.append((self.table, value, values))
                return SimpleNamespace(data=[])
            return SimpleNamespace(execute=execute)
        return SimpleNamespace(eq=eq)


class FakeClient:
    """In-memory tables; apply_data_issue mirrors the SQL function."""

    def __init__(self, tables):
        self.tables = {name: [dict(row) for row in rows] for name, rows in tables.items()}
        self.tables.setdefault("data_issues", [])
        self.updates, self.rpcs = [], []

    def table(self, name):
        return FakeQuery(self, name)

    def rpc(self, name, params):
        def execute():
            assert name == "apply_data_issue"
            self.rpcs.append(params)
            issue = next(r for r in self.tables["data_issues"] if r["id"] == params["p_id"])
            assert issue["status"] in ("OPEN", "PROPOSED")
            company = next((c for c in self.tables["companies"] if c["id"] == issue.get("company_id")), None)
            if issue["kind"] == "COMPANY_DOMAIN":
                value = issue.get("proposed_value") or None
                company.update(domain=value, domain_source="AGENT" if value else None,
                               domain_checked_at=NOW.isoformat() if value else None)
            issue.update(status=params["p_status"], resolved_at=NOW.isoformat(), resolved_by=params["p_by"])
            return SimpleNamespace(data={"status": params["p_status"]})
        return SimpleNamespace(execute=execute)


class FakeHttp:
    """url -> (status, final_url, html); a missing url raises like a timeout."""

    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def get(self, url, headers=None):
        import httpx
        self.calls.append(url)
        if url.endswith("/robots.txt"):
            page = self.pages.get(url)
            return SimpleNamespace(status_code=page[0] if page else 404, text=page[2] if page else "")
        if url not in self.pages:
            raise httpx.ConnectTimeout("timed out")
        status, final_url, html = self.pages[url]
        return SimpleNamespace(status_code=status, url=final_url, text=html)


def company(cid, name, domain=None, source=None, checked=None, country=None, **extra):
    return {"id": cid, "legal_name": name, "normalized_name": name.lower(), "domain": domain, "domain_source": source,
            "domain_checked_at": checked, "country": country, "merged_into_company_id": None, **extra}


def opportunity(cid, score=80):
    return {"company_id": cid, "score": score, "status": "new", "molecules": {"canonical_name": "X"}}


def run(tables, pages=None, **kwargs):
    client = FakeClient(tables)
    http = FakeHttp(pages or {})
    summary = run_data_quality(client, http=http, now=NOW, pause=0, **kwargs)
    return client, http, summary


def issues(client, kind=None):
    return [row for row in client.tables["data_issues"] if kind is None or row["kind"] == kind]


# ---------------------------------------------------------------------------
# Pure checks


def test_domain_kinds():
    assert domain_kind("mail.polimi.it") == "academic"
    assert domain_kind("iitb.ac.in") == "academic"
    assert domain_kind("fda.gov") == "government"
    assert domain_kind("gmail.com") == domain_kind("163.com") == domain_kind("yahoo.co.in") == "webmail"
    assert domain_kind("universal-pharma.com") is None
    assert domain_kind("drreddys.com") is None


def test_garbled_names_flagged_but_fda_abbreviations_are_fine():
    assert garbled_name_reasons("4Quality Control Pharmaceuticals ALKALOID AD")
    assert garbled_name_reasons("Department of Chemistry, Acme")
    assert garbled_name_reasons("Acme Pharma, 123 Main Street")
    assert garbled_name_reasons("Acme Pharma info@acme.com")
    assert garbled_name_reasons("Acme Pharma Tel +91 22 1234 5678")
    assert garbled_name_reasons("One Two Three Four Five Six Seven Eight Nine")
    for fine in ("TARO PHARM INDS", "Dr. Reddy's Laboratories Limited", "3M Company", "UNIT DOSE SERVICES",
                 "QUALITY CARE PRODUCTS LLC", "PFIZER LABS DIV PFIZER INC", "21st Century Pharma"):
        assert garbled_name_reasons(fine) == [], fine


def test_country_from_domain_ignores_generic_endings():
    assert country_from_domain("alkaloid.com.mk") == "North Macedonia"
    assert country_from_domain("krka.si") == "Slovenia"
    assert country_from_domain("unichemlabs.co.in") == "India"
    assert country_from_domain("stada.de") == "Germany"
    assert country_from_domain("takeda.co.jp") == "Japan"
    assert country_from_domain("acme.co.uk") == "United Kingdom"
    for generic in ("sandoz.com", "acme.io", "acme.co", None):
        assert country_from_domain(generic) is None


def test_static_domain_checks():
    heritage = company("heritage", "HERITAGE PHARMS INC", "mail.polimi.it", "LEGACY")
    assert static_domain_issue(heritage)["status"] == "AUTO_FIXED"
    odd = company("odd", "Breckenridge Pharmaceutical, Inc.", "skiresort.com", "LEGACY")
    assert static_domain_issue(odd)["status"] == "OPEN"
    assert static_domain_issue({**odd, "domain_source": "AGENT"}) is None  # Instinct/team set it
    assert static_domain_issue(company("dr", "Dr. Reddy's Laboratories", "drreddys.com", "LEGACY")) is None
    assert static_domain_issue(company("roche", "F. Hoffmann-La Roche AG", "roche.com", "LEGACY")) is None


def test_check_domain_tells_failed_from_blocked():
    resort = "<title>Breckenridge Ski Resort</title><p>Lift tickets and lodging</p>"
    failed = check_domain(FakeHttp({"https://breckenridge.com/": (200, "https://breckenridge.com/", resort)}),
                          "breckenridge.com", "BRECKENRIDGE PHARM", "ua")
    assert (failed.status, failed.reason) == ("FAILED", "not_industry")
    forbidden = check_domain(FakeHttp({"https://breckenridge.com/": (403, "https://breckenridge.com/", "")}),
                             "breckenridge.com", "BRECKENRIDGE PHARM", "ua")
    assert forbidden.status == "BLOCKED"
    assert check_domain(FakeHttp({}), "breckenridge.com", "BRECKENRIDGE PHARM", "ua").status == "BLOCKED"
    robots = {"https://breckenridge.com/robots.txt": (403, "", "")}
    assert check_domain(FakeHttp(robots), "breckenridge.com", "BRECKENRIDGE PHARM", "ua").status == "BLOCKED"


def test_duplicates_pair_the_smaller_row_with_the_bigger_one():
    rows = [company("b1", "BRECKENRIDGE PHARM"), company("b2", "BRECKENRIDGE PHARM"),
            company("apotex", "Apotex Corp"), company("apotex-chem", "Apotex Pharmachem"),
            company("s1", "Sun Pharma", "sunpharma.com"), company("s2", "Sun Pharmaceutical Industries Ltd", "www.sunpharma.com")]
    found = duplicate_issues(rows, {"b2": 5, "b1": 1, "s1": 3})
    pairs = {(row["company_id"], row["other_company_id"]) for row in found}
    assert pairs == {("b1", "b2"), ("s2", "s1")}
    assert all(row["dedupe_key"].startswith("guard:duplicate_company:") for row in found)


def test_contact_checks():
    heritage = company("heritage", "HERITAGE PHARMS INC", "heritagepharma.com")
    lux = {"id": "c1", "company_id": "heritage", "primary_email": "a.lux@mail.polimi.it", "email_status": "PATTERN_GUESS"}
    assert contact_issue(lux, heritage, [])["kind"] == "CONTACT_WRONG_COMPANY"
    assert contact_issue(lux, heritage, ["Politecnico di Milano"])["kind"] == "CONTACT_WRONG_COMPANY"
    # An affiliation that names the company keeps the person; the unverified academic email is still raised.
    assert contact_issue(lux, heritage, ["Heritage Pharmaceuticals Inc., East Brunswick"])["kind"] == "CONTACT_EMAIL"
    assert contact_issue({**lux, "email_status": "VERIFIED_PUBLIC"}, heritage, ["Heritage Pharmaceuticals Inc., East Brunswick"]) is None
    assert "lux" not in contact_issue(lux, heritage, [])["detail"].lower()  # no names in details
    wrong = {"id": "c2", "company_id": "heritage", "primary_email": "jdoe@otherfirm.com", "email_status": "PATTERN_GUESS"}
    assert contact_issue(wrong, heritage, [])["kind"] == "CONTACT_EMAIL"
    assert contact_issue({**wrong, "email_status": "VERIFIED_PUBLIC"}, heritage, []) is None
    assert contact_issue({**wrong, "primary_email": "jdoe@heritagepharma.com"}, heritage, []) is None
    assert contact_issue({**wrong, "primary_email": "jdoe@us.heritage-labs.com"}, heritage, []) is None


# ---------------------------------------------------------------------------
# The whole run


def base_tables():
    return {
        "companies": [
            company("heritage", "HERITAGE PHARMS INC", "mail.polimi.it", "LEGACY"),
            company("breck", "BRECKENRIDGE PHARM", "breckenridge.com", "AUTO_DISCOVERED", "2026-10-01T00:00:00+00:00"),
            company("breck-2", "BRECKENRIDGE PHARM"),
            company("ascend", "Ascend Laboratories, LLC", "ascendlabs.com", "AUTO_DISCOVERED", "2026-10-01T00:00:00+00:00"),
            company("alkaloid", "4Quality Control Pharmaceuticals ALKALOID AD", "alkaloid.com.mk", "AGENT", NOW.isoformat()),
            company("taro", "TARO PHARM INDS", "taro.com", "AGENT", NOW.isoformat(), country="Israel"),
            company("krka", "KRKA", None),
        ],
        "opportunities": [opportunity(cid) for cid in ("heritage", "breck", "ascend", "alkaloid", "taro", "krka")],
        "contacts": [
            {"id": "lux", "company_id": "heritage", "primary_email": "alberto.lux@mail.polimi.it", "email_status": "PATTERN_GUESS",
             "hidden_reason": None, "merged_into_contact_id": None},
            {"id": "ok", "company_id": "taro", "primary_email": "someone@taro.com", "email_status": "PATTERN_GUESS",
             "hidden_reason": None, "merged_into_contact_id": None},
        ],
        "contact_sources": [{"id": "s1", "contact_id": "lux", "extraction_json": {"affiliation": "Politecnico di Milano, Italy"}}],
    }


def test_run_fixes_safe_cases_and_raises_the_rest(tmp_path):
    resort = "<title>Breckenridge Ski Resort</title><p>Lift tickets and lodging</p>"
    pages = {"https://breckenridge.com/": (200, "https://breckenridge.com/", resort),
             "https://ascendlabs.com/": (403, "https://ascendlabs.com/", "")}
    client, http, summary = run(base_tables(), pages, out_dir=tmp_path)
    companies = {row["id"]: row for row in client.tables["companies"]}

    # polimi domain cleared without fetching it. A homepage that answers but reads
    # as off-topic is only flagged: script-rendered pharma sites look like that too.
    assert companies["heritage"]["domain"] is None
    assert "https://mail.polimi.it/" not in http.calls
    assert companies["breck"]["domain"] == "breckenridge.com"
    domain_fixes = {row["company_id"]: row for row in issues(client, "COMPANY_DOMAIN")}
    assert domain_fixes["heritage"]["status"] == "AUTO_FIXED" and domain_fixes["breck"]["status"] == "OPEN"
    assert domain_fixes["breck"]["current_value"] == "breckenridge.com"
    # A 403 is not evidence: the website stays and waits another 30 days.
    assert companies["ascend"]["domain"] == "ascendlabs.com"
    assert companies["ascend"]["domain_checked_at"] == NOW.isoformat()
    assert "ascend" not in domain_fixes
    assert summary["rechecked"] == 2 and summary["recheck_blocked"] == 1

    name = issues(client, "COMPANY_NAME")
    assert [(row["company_id"], row["status"]) for row in name] == [("alkaloid", "OPEN")]
    country = issues(client, "COMPANY_COUNTRY")
    assert [(row["company_id"], row["proposed_value"], row["status"]) for row in country] == [("alkaloid", "North Macedonia", "PROPOSED")]
    dup = issues(client, "DUPLICATE_COMPANY")
    assert [(row["company_id"], row["other_company_id"]) for row in dup] == [("breck-2", "breck")]
    wrong = issues(client, "CONTACT_WRONG_COMPANY")
    assert [(row["contact_id"], row["status"]) for row in wrong] == [("lux", "OPEN")]
    assert not issues(client, "CONTACT_EMAIL")
    assert summary["auto_fixed"] == {"COMPANY_DOMAIN": 1} and not summary["errors"]

    report = (tmp_path / "README.md").read_text()
    assert "| COMPANY_DOMAIN | 1 | 0 | 1 | 0 | 0 |" in report
    assert "4Quality Control Pharmaceuticals ALKALOID AD" in report
    assert "lux" not in report.lower()  # the repository is public: no person names or emails

    # A second run raises nothing new.
    before = len(client.tables["data_issues"])
    again = run_data_quality(client, http=http, now=NOW, pause=0)
    assert len(client.tables["data_issues"]) == before and not again["raised"] and not again["auto_fixed"]


def test_dismissed_issues_are_not_raised_again():
    tables = base_tables()
    tables["data_issues"] = [
        {"id": "d1", "kind": "COMPANY_NAME", "status": "DISMISSED", "source": "GUARD", "company_id": "alkaloid",
         "current_value": "4Quality Control Pharmaceuticals ALKALOID AD",
         "dedupe_key": "guard:company_name:alkaloid:4Quality Control Pharmaceuticals ALKALOID AD"},
        {"id": "d2", "kind": "COMPANY_DOMAIN", "status": "DISMISSED", "source": "GUARD", "company_id": "heritage",
         "current_value": "mail.polimi.it", "dedupe_key": "guard:company_domain:heritage:mail.polimi.it"},
    ]
    client, _, _ = run(tables)
    assert not [row for row in issues(client, "COMPANY_NAME") if row["id"] != "d1"]
    assert {row["id"]: row["status"] for row in issues(client)}["d2"] == "DISMISSED"
    assert next(row for row in client.tables["companies"] if row["id"] == "heritage")["domain"] == "mail.polimi.it"


def test_instinct_proposal_is_applied_only_when_the_homepage_confirms_it():
    tables = {
        "companies": [company("breck", "BRECKENRIDGE PHARM"), company("ascend", "Ascend Laboratories, LLC")],
        "opportunities": [opportunity("breck"), opportunity("ascend")],
        "data_issues": [
            {"id": "p1", "kind": "COMPANY_DOMAIN", "status": "PROPOSED", "source": "INSTINCT", "proposed_by": "instinct",
             "company_id": "breck", "proposed_value": "breckenridgepharma.com", "dedupe_key": "company_domain:breck:breckenridgepharma.com"},
            {"id": "p2", "kind": "COMPANY_DOMAIN", "status": "PROPOSED", "source": "INSTINCT", "proposed_by": "instinct",
             "company_id": "ascend", "proposed_value": "ascendpharma.de", "dedupe_key": "company_domain:ascend:ascendpharma.de"},
        ],
    }
    shop = "<title>Ascend Pharma - Online Apotheke</title><meta name='description' content='pharma shop'><a>In den Warenkorb</a>"
    pages = {"https://breckenridgepharma.com/": (200, "https://www.breckenridgepharma.com/", PHARMA.format(name="Breckenridge Pharmaceutical")),
             "https://ascendpharma.de/": (200, "https://ascendpharma.de/", shop)}
    client, _, summary = run(tables, pages)
    status = {row["id"]: row["status"] for row in issues(client)}
    assert status == {"p1": "AUTO_FIXED", "p2": "PROPOSED"}
    companies = {row["id"]: row for row in client.tables["companies"]}
    assert companies["breck"]["domain"] == "breckenridgepharma.com" and companies["breck"]["domain_source"] == "AGENT"
    assert companies["ascend"]["domain"] is None
    assert summary["instinct_applied"] == 1


def test_legacy_site_that_redirects_elsewhere_is_raised_not_cleared():
    tables = {"companies": [company("mylan", "Mylan Pharmaceuticals Inc", "mylan.com", "LEGACY")],
              "opportunities": [opportunity("mylan")]}
    pages = {"https://mylan.com/": (200, "https://www.viatris.com/", PHARMA.format(name="Viatris"))}
    client, _, _ = run(tables, pages)
    assert client.tables["companies"][0]["domain"] == "mylan.com"
    assert [(row["kind"], row["status"]) for row in issues(client)] == [("COMPANY_DOMAIN", "OPEN")]


def test_guard_issue_is_closed_once_the_value_changed():
    tables = {"companies": [company("acme", "Acme Pharma", "acme.com", "AGENT", NOW.isoformat())],
              "opportunities": [opportunity("acme")],
              "data_issues": [{"id": "old", "kind": "COMPANY_DOMAIN", "status": "OPEN", "source": "GUARD", "company_id": "acme",
                               "current_value": "wrong.com", "dedupe_key": "guard:company_domain:acme:wrong.com"}]}
    client, _, summary = run(tables)
    assert issues(client)[0]["status"] == "FIXED" and summary["stale_closed"] == 1


def test_workflow_runs_daily_after_the_crawl_and_commits_the_report():
    text = Path(".github/workflows/data-quality.yml").read_text()
    assert '"40 3 * * *"' in text and "workflow_dispatch" in text and "contents: write" in text
    assert "python scripts/data_quality.py" in text and "git add reports/data-quality" in text
    assert "CRAWLER_USER_AGENT" in text


def test_duplicates_need_more_than_a_shared_industry_word():
    from impurity_leads.data_quality import duplicate_issues
    rows = [{"id": "a", "legal_name": "SK Chemicals Co., Ltd."}, {"id": "b", "legal_name": "JB Chemicals and Pharmaceuticals Ltd"},
            {"id": "c", "legal_name": "HETERO LABS"}, {"id": "d", "legal_name": "HETERO LABS LTD VI"}]
    pairs = {(r["company_id"], r["other_company_id"]) for r in duplicate_issues(rows, {"c": 5})}
    assert pairs == {("d", "c")}
