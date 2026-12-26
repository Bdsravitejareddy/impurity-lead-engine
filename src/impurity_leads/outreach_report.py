"""Daily outreach report: which send times and wording get replies.

Reads every logged send (the dashboard's Send queue and Instinct's
agent_log_touch) and the replies that followed, and writes
reports/outreach/sends.csv (one row per message, no person names) and
reports/outreach/README.md (reply rates by local weekday, hour, length,
message type, market and wording). The GitHub workflow commits both.
"""

from __future__ import annotations

import csv
import io
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from impurity_leads.seed_sources import _paged

REPLY_WINDOW = timedelta(days=21)
POSITIVE = {"REPLIED", "MEETING_BOOKED"}
REPLIES = POSITIVE | {"NOT_INTERESTED", "WRONG_PERSON"}

# Same rule as web/src/lib/sendSchedule.ts.
COUNTRY_ZONES = {
    "india": "Asia/Kolkata", "in": "Asia/Kolkata", "usa": "America/New_York", "us": "America/New_York",
    "united states": "America/New_York", "uk": "Europe/London", "gb": "Europe/London", "united kingdom": "Europe/London",
    "ireland": "Europe/Dublin", "ie": "Europe/Dublin", "germany": "Europe/Berlin", "de": "Europe/Berlin",
    "switzerland": "Europe/Zurich", "ch": "Europe/Zurich", "france": "Europe/Paris", "fr": "Europe/Paris",
    "netherlands": "Europe/Amsterdam", "nl": "Europe/Amsterdam", "denmark": "Europe/Copenhagen", "dk": "Europe/Copenhagen",
    "belgium": "Europe/Brussels", "be": "Europe/Brussels", "italy": "Europe/Rome", "it": "Europe/Rome",
    "spain": "Europe/Madrid", "es": "Europe/Madrid", "austria": "Europe/Vienna", "at": "Europe/Vienna",
    "slovenia": "Europe/Ljubljana", "si": "Europe/Ljubljana", "croatia": "Europe/Zagreb", "hr": "Europe/Zagreb",
    "north macedonia": "Europe/Skopje", "mk": "Europe/Skopje", "israel": "Asia/Jerusalem", "il": "Asia/Jerusalem",
    "japan": "Asia/Tokyo", "jp": "Asia/Tokyo", "china": "Asia/Shanghai", "cn": "Asia/Shanghai",
    "korea": "Asia/Seoul", "kr": "Asia/Seoul", "canada": "America/Toronto", "ca": "America/Toronto",
    "egypt": "Africa/Cairo", "eg": "Africa/Cairo",
}
STOP_WORDS = set("""a an and are as at be but by for from has have i if in is it its me my of on or our so that the
their them they this to was we were what when where which who will with you your am do does how would could
""".split())


def recipient_zone(country: str | None, region: str | None) -> str:
    zone = COUNTRY_ZONES.get(str(country or "").strip().lower())
    return zone or ("Asia/Kolkata" if region == "DOMESTIC" else "America/New_York")


def _when(value: Any) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc)


@dataclass
class Send:
    sent_at: datetime
    contact_id: str
    zone: str
    region: str
    company: str
    channel: str
    kind: str
    body: str
    outcome: str = ""
    hours_to_reply: float | None = None

    @property
    def local(self) -> datetime:
        return self.sent_at.astimezone(ZoneInfo(self.zone))

    @property
    def replied(self) -> bool:
        return self.outcome in REPLIES

    @property
    def words(self) -> list[str]:
        return re.findall(r"[a-z][a-z'-]+", self.body.lower())

    @property
    def opening(self) -> str:
        # The first words after the greeting ("Dr Khopade," / "Hi Jane,").
        text = re.sub(r"^\s*(hi|hello|dear|dr\.?)?\s*[\w.' -]{0,40},\s*", "", self.body.strip(), flags=re.I)
        return " ".join(text.split()[:4])


def collect_sends(touches: Iterable[dict], drafts: Iterable[dict], contacts: dict[str, dict], companies: dict[str, dict]) -> list[Send]:
    """One Send per outbound message, with the first reply that followed it."""
    drafts_by_id = {str(d["id"]): d for d in drafts}
    touches = sorted((t for t in touches if _when(t.get("occurred_at"))), key=lambda t: _when(t["occurred_at"]))
    inbound = defaultdict(list)
    for t in touches:
        if t.get("direction") == "INBOUND":
            inbound[str(t["contact_id"])].append(t)
    sends: list[Send] = []
    for t in touches:
        if t.get("direction") != "OUTBOUND" or t.get("outcome") != "SENT":
            continue
        draft = drafts_by_id.get(str(t.get("submission_id") or "")) or {}
        if not draft:  # Instinct's agent_log_touch: match its approved draft by contact and time
            draft = next((d for d in drafts_by_id.values() if str(d.get("contact_id")) == str(t["contact_id"])
                          and d.get("sent_at") and abs((_when(d["sent_at"]) - _when(t["occurred_at"])).total_seconds()) < 3600), {})
        payload = draft.get("payload") or {}
        contact = contacts.get(str(t["contact_id"])) or {}
        company = companies.get(str(contact.get("company_id"))) or {}
        sent_at = _when(t["occurred_at"])
        send = Send(sent_at=sent_at, contact_id=str(t["contact_id"]),
                    zone=recipient_zone(company.get("country"), company.get("region")),
                    region=company.get("region") or "INTERNATIONAL",
                    company=company.get("legal_name") or company.get("normalized_name") or "",
                    channel=t.get("channel") or payload.get("channel") or "",
                    kind=(payload.get("linkedin_type") or ("EMAIL" if t.get("channel") == "EMAIL" else "NOTE")),
                    body=payload.get("body") or "")
        for reply in inbound.get(send.contact_id, []):
            at = _when(reply["occurred_at"])
            if sent_at <= at <= sent_at + REPLY_WINDOW and reply.get("outcome") != "NO_REPLY":
                send.outcome = reply.get("outcome") or "REPLIED"
                send.hours_to_reply = round((at - sent_at).total_seconds() / 3600, 1)
                break
        else:
            if any(r.get("outcome") == "NO_REPLY" and _when(r["occurred_at"]) >= sent_at for r in inbound.get(send.contact_id, [])):
                send.outcome = "NO_REPLY"
        sends.append(send)
    return sends


def _band(hour: int) -> str:
    start = (hour // 2) * 2
    return f"{start:02d}:00–{start + 2:02d}:00"


def _length_band(n: int) -> str:
    for limit, label in ((300, "≤300 chars"), (600, "301–600"), (1000, "601–1000")):
        if n <= limit:
            return label
    return ">1000"


def _table(title: str, sends: list[Send], key, order: list[str] | None = None) -> str:
    groups: dict[str, list[Send]] = defaultdict(list)
    for s in sends:
        groups[key(s)].append(s)
    names = order or sorted(groups)
    lines = [f"### {title}", "", "| | Sent | Replied | Reply rate | Positive |", "|---|---:|---:|---:|---:|"]
    for name in names:
        rows = groups.get(name, [])
        if not rows:
            continue
        replied = sum(s.replied for s in rows)
        positive = sum(s.outcome in POSITIVE for s in rows)
        lines.append(f"| {name} | {len(rows)} | {replied} | {replied / len(rows):.0%} | {positive} |")
    return "\n".join(lines) + "\n"


def build_report(sends: list[Send], now: datetime | None = None) -> tuple[str, str]:
    """Return (csv_text, markdown)."""
    now = now or datetime.now(timezone.utc)
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["sent_at_utc", "local_day", "local_time", "zone", "market", "company", "channel", "type",
                     "length", "word_count", "opening", "outcome", "hours_to_reply"])
    for s in sorted(sends, key=lambda s: s.sent_at):
        writer.writerow([s.sent_at.isoformat(timespec="minutes"), s.local.strftime("%a"), s.local.strftime("%H:%M"), s.zone,
                         s.region, s.company, s.channel, s.kind, len(s.body), len(s.words), s.opening, s.outcome or "WAITING",
                         "" if s.hours_to_reply is None else s.hours_to_reply])
    total = len(sends)
    decided = [s for s in sends if s.replied or s.outcome == "NO_REPLY" or now - s.sent_at > REPLY_WINDOW]
    replied = sum(s.replied for s in sends)
    md = [f"# Outreach report", "", f"_Updated {now:%Y-%m-%d %H:%M} UTC. Times are the recipient's local time._", ""]
    if not total:
        md += ["No sends logged yet. Log each send with **I sent it** in the dashboard's Send queue, and each reply with **Replied** / **No reply**.", ""]
        return out.getvalue(), "\n".join(md)
    md += [f"**{total} sent · {replied} replied ({replied / total:.0%}) · {total - len(decided)} still inside the 21-day reply window.**", ""]
    if total < 30:
        md += [f"> Only {total} sends so far: treat the patterns below as hints until there are about 30.", ""]
    days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    md.append(_table("By weekday", sends, lambda s: s.local.strftime("%a"), days))
    md.append(_table("By time of day", sends, lambda s: _band(s.local.hour)))
    md.append(_table("By message type", sends, lambda s: s.kind))
    md.append(_table("By length", sends, lambda s: _length_band(len(s.body)), ["≤300 chars", "301–600", "601–1000", ">1000"]))
    md.append(_table("By market", sends, lambda s: s.region))
    # Words: reply rate of messages that use a word versus those that do not.
    with_body = [s for s in sends if s.body]
    if with_body:
        base = sum(s.replied for s in with_body) / len(with_body)
        seen = Counter(w for s in with_body for w in set(s.words) if w not in STOP_WORDS and len(w) > 3)
        scored = []
        for word, count in seen.items():
            if count < 3 or count == len(with_body):
                continue
            hits = [s for s in with_body if word in s.words]
            scored.append((sum(s.replied for s in hits) / len(hits) - base, word, len(hits)))
        scored.sort(reverse=True)
        md += ["### Words", "", f"Reply rate of messages using the word, against {base:.0%} for all messages (words in at least 3 messages).", "",
               "| Word | Messages | Difference |", "|---|---:|---:|"]
        for diff, word, n in scored[:10] + [x for x in scored[-5:] if x not in scored[:10]]:
            md.append(f"| {word} | {n} | {diff:+.0%} |")
        md.append("")
        openings = Counter(s.opening.lower() for s in with_body if s.opening)
        md += ["### Openings", "", "| Opening words | Sent | Replied |", "|---|---:|---:|"]
        for opening, n in openings.most_common(10):
            md.append(f"| {opening} | {n} | {sum(s.replied for s in with_body if s.opening.lower() == opening)} |")
        md.append("")
    md += ["Raw rows: [sends.csv](sends.csv) (no person names)."]
    return out.getvalue(), "\n".join(md) + "\n"


def run_outreach_report(client, out_dir: Path) -> dict[str, Any]:
    touches = list(_paged(lambda: client.table("contact_touches").select(
        "id,contact_id,channel,direction,outcome,occurred_at,submission_id").order("id")))
    drafts = list(_paged(lambda: client.table("agent_submissions").select(
        "id,contact_id,payload,sent_at").eq("kind", "DRAFT").order("id")))
    contact_ids = {str(t["contact_id"]) for t in touches}
    contacts = {str(c["id"]): c for c in _paged(lambda: client.table("contacts").select("id,company_id").order("id")) if str(c["id"]) in contact_ids}
    companies = {str(c["id"]): c for c in _paged(lambda: client.table("companies").select("id,legal_name,normalized_name,country,region").order("id"))}
    sends = collect_sends(touches, drafts, contacts, companies)
    csv_text, markdown = build_report(sends)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "sends.csv").write_text(csv_text)
    (out_dir / "README.md").write_text(markdown)
    return {"sends": len(sends), "replied": sum(s.replied for s in sends)}
