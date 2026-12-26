from datetime import datetime, timezone

from impurity_leads.lead_analysis import export_batch, import_analyses, validate

NOW = datetime(2026, 12, 26, tzinfo=timezone.utc)


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, table, action="select", payload=None):
        self.table, self.action, self.payload, self.filters, self._limit = table, action, payload, [], None
        self._order = None

    def select(self, *_):
        return self

    def eq(self, key, value):
        self.filters.append(lambda row: row.get(key) == value)
        return self

    def neq(self, key, value):
        self.filters.append(lambda row: row.get(key) != value)
        return self

    def in_(self, key, values):
        self.filters.append(lambda row: row.get(key) in values)
        return self

    def is_(self, key, value):
        self.filters.append(lambda row: row.get(key) is None)
        return self

    def order(self, key, desc=False):
        self._order = (key, desc)
        return self

    def limit(self, value):
        self._limit = value
        return self

    def execute(self):
        if self.action == "upsert":
            if self.table.fail:
                raise RuntimeError("db down")
            rows = [row for row in self.table.rows if row["opportunity_id"] != self.payload["opportunity_id"]]
            self.table.rows[:] = rows + [dict(self.payload)]
            return _Result([self.payload])
        rows = [row for row in self.table.rows if all(check(row) for check in self.filters)]
        if self._order:
            key, desc = self._order
            rows.sort(key=lambda row: row.get(key) or 0, reverse=desc)
        return _Result(rows[: self._limit] if self._limit else rows)


class _Table:
    def __init__(self, rows, fail=False):
        self.rows, self.fail = rows, fail

    def select(self, *_):
        return _Query(self)

    def upsert(self, payload, on_conflict=None):
        return _Query(self, "upsert", payload)


class _Client:
    def __init__(self, **tables):
        self.tables = {name: _Table(rows) for name, rows in tables.items()}

    def table(self, name):
        return self.tables.setdefault(name, _Table([]))


def _client(analyses=()):
    return _Client(
        opportunities=[
            {"id": "o1", "company_id": "c1", "molecule_id": "m1", "priority": "HOT", "score": 95, "status": "new"},
            {"id": "o2", "company_id": "c2", "molecule_id": "m1", "priority": "HIGH", "score": 80, "status": "new"},
            {"id": "o3", "company_id": "c2", "molecule_id": "m1", "priority": "REVIEW", "score": 60, "status": "new"},
            {"id": "o4", "company_id": "c1", "molecule_id": "m1", "priority": "HOT", "score": 99, "status": "dismissed"},
        ],
        companies=[{"id": "c1", "legal_name": "Lupin Ltd", "domain": "lupin.com"}, {"id": "c2", "legal_name": "Cipla Ltd"}],
        molecules=[{"id": "m1", "canonical_name": "Sitagliptin"}],
        signals=[{"company_id": "c1", "molecule_id": "m1", "signal_type": "fda_application", "event_date": "2026-11-01",
                  "evidence_text": "ANDA approved", "source_url": "https://fda.gov/x"}],
        contacts=[{"company_id": "c1", "display_name": "A Rao", "title": "Head QC", "role_fit_score": 80,
                   "merged_into_contact_id": None, "hidden_reason": None},
                  {"company_id": "c1", "display_name": "Board of Directors", "role_fit_score": 90,
                   "merged_into_contact_id": None, "hidden_reason": "not_a_person"}],
        lead_analyses=list(analyses),
    )


def test_export_takes_hot_high_leads_with_evidence_and_people():
    batch = export_batch(_client(), now=NOW)
    assert [lead["opportunity_id"] for lead in batch] == ["o1", "o2"]
    lupin = batch[0]
    assert lupin["company"] == "Lupin Ltd" and lupin["molecule"] == "Sitagliptin"
    assert lupin["evidence"][0]["url"] == "https://fda.gov/x"
    assert [c["name"] for c in lupin["contacts"]] == ["A Rao"]  # hidden rows are left out


def test_recently_analysed_leads_wait_and_unanalysed_go_first():
    recent = {"opportunity_id": "o1", "analysed_at": "2026-12-24T00:00:00+00:00"}
    assert [lead["opportunity_id"] for lead in export_batch(_client([recent]), now=NOW)] == ["o2"]
    old = {"opportunity_id": "o1", "analysed_at": "2026-12-01T00:00:00+00:00"}
    assert [lead["opportunity_id"] for lead in export_batch(_client([old]), now=NOW)] == ["o2", "o1"]


def test_validate_rejects_bad_rows_and_trims_text():
    assert validate({"opportunity_id": "o1", "verdict": "maybe", "why_now": "x"})[1]
    assert validate({"opportunity_id": "o1", "verdict": "PURSUE"})[1]
    assert validate({"opportunity_id": "zz", "verdict": "PURSUE", "why_now": "x"}, {"o1"})[1]
    row, error = validate({"opportunity_id": "o1", "verdict": "pursue", "why_now": "  New ANDA \n filed ", "confidence": 3,
                           "evidence_urls": ["https://fda.gov/x", "not a url"]})
    assert error is None and row["verdict"] == "PURSUE" and row["why_now"] == "New ANDA filed"
    assert row["confidence"] == 1.0 and row["evidence_urls"] == ["https://fda.gov/x"]


def test_import_saves_valid_rows_and_reports_the_rest():
    client = _client()
    exported = export_batch(client, now=NOW)
    result = import_analyses(client, [
        {"opportunity_id": "o1", "verdict": "PURSUE", "why_now": "New ANDA approval", "confidence": 0.7},
        {"opportunity_id": "o2", "verdict": "??", "why_now": "x"},
    ], model="claude-haiku-5-5", exported=exported, now=NOW)
    assert result["saved"] == 1 and result["rejected"] == 1
    saved = client.tables["lead_analyses"].rows[0]
    assert saved["model"] == "claude-haiku-5-5" and saved["evidence_count"] == 1
    # Re-running replaces the row instead of adding another.
    import_analyses(client, [{"opportunity_id": "o1", "verdict": "WATCH", "why_now": "Quieter"}], model="m", exported=exported, now=NOW)
    assert [row["verdict"] for row in client.tables["lead_analyses"].rows] == ["WATCH"]


def test_import_keeps_going_when_a_save_fails():
    client = _client()
    client.tables["lead_analyses"].fail = True
    result = import_analyses(client, [{"opportunity_id": "o1", "verdict": "NOISE", "why_now": "Old"}], model="m", now=NOW)
    assert result["saved"] == 0 and "db down" in result["errors"][0]
