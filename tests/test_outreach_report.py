from datetime import datetime, timezone

from impurity_leads.outreach_report import build_report, collect_sends


def test_report_counts_replies_by_local_time_and_wording():
    companies = {"co-us": {"legal_name": "Breckenridge", "region": "INTERNATIONAL"}, "co-in": {"legal_name": "Sun", "country": "India", "region": "DOMESTIC"}}
    contacts = {"c1": {"company_id": "co-us"}, "c2": {"company_id": "co-in"}, "c3": {"company_id": "co-us"}}
    drafts = [
        {"id": "d1", "contact_id": "c1", "payload": {"channel": "LINKEDIN", "linkedin_type": "NOTE", "body": "Dr Smith, curious how your team sources nitrosamine standards."}},
        {"id": "d2", "contact_id": "c2", "payload": {"channel": "LINKEDIN", "linkedin_type": "MESSAGE", "body": "Dr Rao, how do you source impurity standards?"}},
        {"id": "d3", "contact_id": "c3", "payload": {"channel": "LINKEDIN", "linkedin_type": "NOTE", "body": "Dr Lee, curious about nitrosamine sourcing."}, "sent_at": "2026-12-29T15:10:00+00:00"},
    ]
    touches = [
        {"contact_id": "c1", "direction": "OUTBOUND", "outcome": "SENT", "channel": "LINKEDIN", "occurred_at": "2026-12-29T15:00:00+00:00", "submission_id": "d1"},
        {"contact_id": "c1", "direction": "INBOUND", "outcome": "REPLIED", "channel": "LINKEDIN", "occurred_at": "2026-12-30T15:00:00+00:00", "submission_id": "d1"},
        {"contact_id": "c2", "direction": "OUTBOUND", "outcome": "SENT", "channel": "LINKEDIN", "occurred_at": "2026-12-29T05:00:00+00:00", "submission_id": "d2"},
        {"contact_id": "c2", "direction": "INBOUND", "outcome": "NO_REPLY", "channel": "LINKEDIN", "occurred_at": "2027-01-10T05:00:00+00:00", "submission_id": "d2"},
        # Instinct-logged send: no submission_id, matched to its draft by contact and time.
        {"contact_id": "c3", "direction": "OUTBOUND", "outcome": "SENT", "channel": "LINKEDIN", "occurred_at": "2026-12-29T15:10:00+00:00"},
    ]
    sends = collect_sends(touches, drafts, contacts, companies)
    assert [(s.kind, s.outcome, s.zone) for s in sends] == [("MESSAGE", "NO_REPLY", "Asia/Kolkata"), ("NOTE", "REPLIED", "America/New_York"), ("NOTE", "", "America/New_York")]
    assert sends[1].local.hour == 10 and sends[1].hours_to_reply == 24.0
    assert sends[0].opening.startswith("how do you")
    csv_text, md = build_report(sends, now=datetime(2027, 1, 12, tzinfo=timezone.utc))
    assert "Smith" not in csv_text and "Rao" not in csv_text
    assert "3 sent · 1 replied (33%)" in md and "### By weekday" in md and "| Tue | 3 | 1 | 33% | 1 |" in md


def test_empty_report_explains_how_to_log():
    _, md = build_report([])
    assert "No sends logged yet" in md
