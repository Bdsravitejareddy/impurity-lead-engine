# Instinct agent access

Instinct (the research and outreach assistant) works through six database functions,
never through tables. Migration: `supabase/migrations/20261228100000_instinct_agent.sql`.

## Setup
1. Dashboard → Settings → **Instinct agent** → **Create agent key**. The key is shown once;
   only its SHA-256 hash is stored. Give it to Instinct through its secure save link.
2. **Copy setup for Instinct** copies the endpoint list (no secret in it) to paste to Instinct.
3. Revoke a key from the same panel at any time; calls with it fail immediately.

## Calls
`POST <SUPABASE_URL>/rest/v1/rpc/<function>` with headers `apikey` and
`Authorization: Bearer` set to the public publishable key, plus `x-agent-key: <agent key>`.

| Function | Body | Does |
|---|---|---|
| `agent_jobs` | `{"p_limit": 25, "p_offset": 0, "p_region": "INTERNATIONAL"}` | `{region, total, offset, limit, has_more, jobs}` (each known contact has `needs`: title / linkedin / email / full_name, and `pending_update`; each job has `profiles_to_complete`) (`p_region` INTERNATIONAL or DOMESTIC = India; omit for all): HOT/HIGH leads, fewest reachable people first, with domain (or a guess from contacts' work emails, flagged), known contacts (id, name key, title) and open research |
| `agent_submit_contact` | `{"p": {...}}` | A person for a lead: `opportunity_id`, `name`, `title`, `evidence_urls` (required), `email`, `email_source_url`, `linkedin_url`, `reason`, `technical_context`, `company_domain`, `company_country` (fill blanks on approval) |
| `agent_submit_draft` | `{"p": {...}}` | Email (`subject`, `body` < 4000) or LinkedIn `linkedin_type` NOTE (≤ 300 characters) or MESSAGE (≤ 1000). Every draft opens "Hi <first name>," then "Hope you're doing well." and closes "Thanks,"; a MESSAGE thanks them for connecting, says we're building a product focused on impurity sourcing (R&D-backed), asks one curious question about their work and asks for a 10–15 minute chat; one draft per person at a time for `contact_id` or `contact_submission_id`. Drafts naming SVAK are refused |
| `agent_approved_drafts` | `{}` | Drafts the team approved and that are not sent yet |
| `agent_log_touch` | `{"p": {...}}` | Log a send/reply/meeting (`submission_id`, `contact_id` or `email`); marks an approved draft sent |
| `agent_outreach` | `{"p_days": 30}` | Recent touches and follow-ups due |
| `agent_submit_profile` | `{"p": {...}}` | Complete a known person (`contact_id` from `known_contacts`): `title`, `department`, `linkedin_url`, `email` + `email_source_url`, `full_name` (same surname), `evidence_urls` (required). Approval shows old → new; an approved title replaces the old one, a published email replaces a guessed one Also `jtbd` [{statement, basis, discovery_question?, provenance}], `problems` [{problem, context?, observed_date?}], `career` [{company_name, title, start_date?, end_date?}], `education` [{institution, degree?, field?, end_date?}]: written to Contact 360 (JTBD, Problems, Career tabs) on approval. The queue lists people missing a function, JTBD or career too. |
| `agent_ledger` | `{"p_days": 90}` | Every person the agent added or completed and every draft it wrote (type, length, lead, sent or not), with status, what changed and whether the profile is now complete |
| `agent_profile_queue` | `{"p_limit": 25, "p_offset": 0, "p_region": null}` | Every visible person whose profile has gaps (analytical / QC / regulatory first, then no title yet, then the rest; best leads and international first within that; `p_limit` up to 100), with needs, company, leads and where we found them; `to_complete` / `complete` counts |
| `agent_profile_skip` | `{"p": {...}}` | `NOT_FOUND` (skip 30 days, free) or `WRONG_PERSON` / `LEFT_COMPANY` with `evidence_urls` (a flag; approval hides the person). For `LEFT_COMPANY` add `new_company` (+ optional `new_company_domain`, `new_title`) and approval moves them to that company instead, creating it if new. For a `CONTACT_WRONG_COMPANY` data fix, put the new company in `proposed_value` to move rather than hide. |
| `agent_data_issues` | `{"p_limit": 50}` | Open data problems found by the daily data-quality check |
| `agent_propose_fix` | `{"p": {...}}` | Propose a fix for an issue (`issue_id`) or report a new one (`kind`, `company_id` / `contact_id`, `other_company_id` for duplicates), with `evidence_urls`. Kinds: COMPANY_NAME, COMPANY_DOMAIN, COMPANY_COUNTRY, DUPLICATE_COMPANY, CONTACT_WRONG_COMPANY, CONTACT_EMAIL, OTHER |
| `agent_my_submissions` | `{"p_days": 14}` | Your own submissions with `linkedin_type`, `body_length`, status and review note |
| `agent_usage` | `{}` | Submissions used / limit / remaining in the rolling 24 hours, pending reviews, approved drafts not sent |

## Data quality
- The `data quality` workflow runs daily in GitHub Actions (after the crawl): it re-checks websites against their homepages, clears university/webmail domains, and flags garbled names, missing countries, duplicate companies and people at the wrong firm into `data_issues`. Safe fixes are applied automatically; the rest appear under **Data fixes** on the Research page. The summary is committed to `reports/data-quality/README.md`.
- Instinct reports and proposes fixes with `agent_propose_fix` instead of in chat. A website it proposes is applied automatically once the daily check verifies the homepage names the company.

## Working order
1. `agent_profile_queue`: complete each person (`agent_submit_profile`) or `agent_profile_skip` them.
2. When the queue is empty, `agent_jobs`: add new people for each lead's target roles and draft for them.

## Send queue and outreach report
- Approved LinkedIn drafts appear in the dashboard's **Send queue** (Research page) with a suggested time in the recipient's working day, spaced at least 40 minutes apart, at most 10 a day. Ravi sends each one by hand and clicks **I sent it**, then **Replied** / **Meeting** / **Not interested** / **No reply**.
- Websites the crawler guessed (`domain_source` AUTO_DISCOVERED or LEGACY) are replaced when an approved contact submission gives `company_domain`.
- The `outreach report` workflow writes `reports/outreach/README.md` and `sends.csv` daily: reply rates by local weekday, time, type, length, market and wording (no person names).

## Safety
- Submissions stay `PENDING` until a team member approves them on the Research page;
  approval creates or fills in the contact with its sources and notes.
- Outreach never names SVAK; LinkedIn messages ask how people source standards and materials, not a pitch.
- Instinct may only send drafts returned by `agent_approved_drafts`. LinkedIn messages are sent by hand.
- Each key has a daily cap (200 submit calls in a rolling 24 hours; reads don't count). Settings shows the count per key; every call is logged in `agent_activity`.
- Never give the agent the service-role key.

## Raw professional profiles
A storage-only API for submitting full structured profiles (career, education, publications, colleagues and more) with sources and version history: see [agent-raw-profiles.md](agent-raw-profiles.md).
