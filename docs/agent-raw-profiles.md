# Raw professional profiles API

A storage-only layer for research agents. You submit structured professional information about people; it is validated, de-duplicated, versioned and kept with its sources, marked `PENDING`. You (or another worker) then read it back, process it however you like, and record the processing status.

The layer does not interpret anything: no scoring, JTBD, recommendations or outreach. It never changes contacts, companies, leads or any other existing table or API. To update a dashboard contact, keep using `agent_submit_profile` (see [instinct-agent.md](instinct-agent.md)).

Migration: [`supabase/migrations/20261228260000_agent_raw_profiles.sql`](../supabase/migrations/20261228260000_agent_raw_profiles.sql).

## Permitted use

- Collect only from public professional sources: company and conference pages, journals, patents, ORCID, public profile pages and search results, regulatory filings. Also allowed: data the user gives you, and licensed data.
- Never collect through a logged-in session on a site whose terms forbid automated access (for example LinkedIn). Never collect from private or personal sources.
- Every profile needs `source_urls` and a `collection_method`. Sources are kept with every version, so anyone can check where a fact came from.
- Professional information only. No home addresses, personal phone numbers, family details or other personal data.

## Endpoint and authentication

```
POST https://kifakogrfdlezwloovpv.supabase.co/rest/v1/rpc/<function>
apikey: <public publishable key>
Authorization: Bearer <public publishable key>
x-agent-key: <your agent key>
Content-Type: application/json
```

Use the same key Instinct already has; a team member can create or revoke keys on the Research page. Never use or ask for the service-role key. Every body is `{"p": {...}}`.

| Function | What it does | Counts against the daily limit |
|---|---|---|
| `agent_submit_raw_profile` | Store 1 to 50 profiles | Yes, once per call |
| `agent_get_raw_profiles` | List, filter, page or claim profiles | No |
| `agent_update_raw_profile_status` | Move profiles through processing | No |

The daily limit is the key's existing limit (`daily_limit`, 200 by default), shared with the other `agent_submit_*` calls. A batch of 50 profiles costs one unit.

## Limits

- 50 profiles per submit call.
- 256 KB per profile.
- 2 MB per request.
- 1 to 50 `source_urls` per profile.
- 100 rows per page.
- 100 ids per status update.

## 1. `agent_submit_raw_profile`

Send one profile as `p`, or a batch as `p.profiles`. Each profile is stored or rejected on its own, so one bad profile never fails the batch.

### Profile fields

| Field | Required | Notes |
|---|---|---|
| `contact_id` | one of these three | A dashboard contact (from `agent_profile_queue` / `agent_jobs`). Must exist. |
| `profile_url` | ″ | http(s) link to their main public profile. |
| `full_name` | ″ | |
| `company_id` | no | Must exist. Filled from the contact when omitted. |
| `current_company`, `current_title` | no | Also read from `profile_data` when omitted. |
| `profile_data` | no | JSON object; see the shape below. |
| `raw_source_data` | no | JSON object or list: the excerpts you extracted from, as-is. |
| `source_urls` | **yes** | 1 to 50 http(s) links. |
| `collection_method` | no | `PUBLIC_WEB` (default), `PUBLIC_RECORD`, `COMPANY_PUBLISHED`, `USER_PROVIDED` or `LICENSED_DATA`. |
| `collected_at` | no | ISO-8601. Defaults to now; can't be in the future. |
| `merge` | no | `true`: layer this over the latest version (top-level keys of `profile_data` replace, the rest are kept). Default `false`: this is the whole profile. |

### `profile_data` shape

Every key is optional. Unknown information stays null or is left out; never guess. These keys must be lists when present: `experience`, `positions`, `education`, `skills`, `certifications`, `licences`, `awards`, `projects`, `activities`, `publications`, `patents`, `conferences`, `memberships`, `contact_info`, `colleagues`, `relationships`, `responsibilities`, `languages`. Any other key is accepted as-is.

```json
{
  "full_name": "Yudai Ogawa",
  "headline": "Regulatory CMC Manager",
  "current_company": "Novartis",
  "current_title": "RA CMC Manager",
  "department": "Regulatory Affairs CMC",
  "location": "Basel, Switzerland",
  "summary": "…",
  "total_experience_years": 12,
  "experience": [
    {"company": "Novartis", "title": "RA CMC Manager", "start": "2019-04", "end": null,
     "description": "…", "responsibilities": ["CMC dossiers for small molecules"], "source_url": "https://…"}
  ],
  "education": [{"institution": "Osaka University", "degree": "PhD", "field": "Pharmaceutical Sciences", "end": "2012"}],
  "skills": ["ICH Q3A/B", "Nitrosamine risk assessment"],
  "certifications": [{"name": "RAC", "issuer": "RAPS", "year": 2018}],
  "awards": [], "projects": [], "activities": [],
  "publications": [{"title": "…", "venue": "J Pharm Biomed Anal", "year": 2024, "url": "https://…", "doi": "10.…"}],
  "patents": [{"title": "…", "number": "WO2024…", "year": 2024, "url": "https://…"}],
  "conferences": [{"name": "AAPS PharmSci 360", "year": 2025, "role": "speaker", "talk": "…", "url": "https://…"}],
  "memberships": [{"organisation": "RAPS"}],
  "contact_info": [{"type": "work_email", "value": "…", "source_url": "https://…"}],
  "colleagues": [{"name": "…", "title": "Head of QC", "relationship": "manager", "source_url": "https://…"}],
  "relationships": [{"type": "co-author", "name": "…", "context": "2024 paper", "source_url": "https://…"}],
  "collection_notes": "Public profile + company team page; LinkedIn page not fetched.",
  "extra": {"anything": "else"}
}
```

### Request

```json
{"p": {"profiles": [
  {"contact_id": "44444444-4444-4444-4444-444444444444",
   "profile_url": "https://www.linkedin.com/in/yudai-ogawa/",
   "source_urls": ["https://www.novartis.com/team", "https://orcid.org/0000-0000-0000-0001"],
   "collection_method": "PUBLIC_WEB",
   "profile_data": {"headline": "Regulatory CMC Manager", "skills": ["ICH Q3A/B"]},
   "raw_source_data": {"orcid_excerpt": "…"}},
  {"full_name": "Ana Silva", "current_company": "Teva", "source_urls": ["https://www.tevapharm.com/…"],
   "profile_data": {"experience": "not a list"}}
]}}
```

### Response

```json
{"received": 2, "created": 1, "new_versions": 0, "duplicates": 0, "rejected": 1,
 "results": [
   {"index": 0, "status": "CREATED", "id": "…", "version": 1, "previous_id": null,
    "identity_key": "contact:44444444-4444-4444-4444-444444444444"},
   {"index": 1, "status": "REJECTED", "error": "profile_data.experience must be a list"}
 ]}
```

`status` per profile:

| Status | Meaning |
|---|---|
| `CREATED` | First version for this person. |
| `NEW_VERSION` | The content changed; the old version is kept as history (`previous_id`). |
| `DUPLICATE` | Same content as the latest version. Nothing new is stored except any new `source_urls`. |
| `REJECTED` | Invalid; `error` says why. Fix it and resend. |

### How a person is identified (dedupe and versions)

The layer tries these in order:
1. `contact_id`.
2. A `profile_url` already seen, after normalising: protocol, `www.`, query string and trailing slash are ignored. If that link was first sent with a `contact_id`, later link-only submissions join that contact's history.
3. Otherwise, name plus company.

"Same content" covers the name, link, current company and title, contact, company, `profile_data` and `raw_source_data`. It doesn't cover `source_urls` or `collected_at`, so re-collecting an unchanged profile is a `DUPLICATE`.

Concurrent submissions for the same person are serialised. There is exactly one latest version per person, and version numbers never repeat.

## 2. `agent_get_raw_profiles`

```json
{"p": {"contact_id": "…", "company_id": "…", "profile_url": "https://…", "status": "PENDING" | ["PENDING", "FAILED"],
       "collected_from": "2026-12-01", "collected_to": "2026-12-31",
       "latest_only": true, "include_raw": false, "limit": 25, "offset": 0}}
```

All filters are optional. Results are ordered newest `collected_at` first.
- `latest_only: false` includes older versions.
- `include_raw: true` adds `raw_source_data`, which is left out by default to keep pages small.

```json
{"total": 132, "offset": 0, "limit": 25, "has_more": true,
 "profiles": [{"id": "…", "version": 3, "is_latest": true, "previous_id": "…", "contact_id": "…", "company_id": "…",
   "profile_url": "…", "full_name": "…", "current_company": "…", "current_title": "…", "profile_data": {…},
   "source_urls": […], "collection_method": "PUBLIC_WEB", "content_hash": "…", "processing_status": "PENDING",
   "processing_attempts": 0, "processing_error": null, "collected_at": "…", "created_at": "…", "updated_at": "…",
   "processed_at": null}]}
```

### Claiming work (resumable processing)

```json
{"p": {"claim": true, "limit": 20}}
```

- **What a claim takes:** up to `limit` latest-version profiles that are `PENDING`, oldest first, plus any stuck in `PROCESSING` for over an hour (a crashed worker). It marks them `PROCESSING` and returns them as `{"claimed": n, "profiles": [...]}`.
- **Workers don't collide:** two workers claiming at once never get the same profile.
- **Filters:** `contact_id`, `company_id`, `profile_url` and the date filters also apply to claims.

## 3. `agent_update_raw_profile_status`

```json
{"p": {"ids": ["…", "…"], "status": "PROCESSED"}}
{"p": {"id": "…", "status": "FAILED", "error": "Could not parse experience dates"}}
```

Allowed moves:

| From | To |
|---|---|
| `PENDING` | `PROCESSING` |
| `PROCESSING` | `PROCESSED`, `FAILED`, `PENDING` (release) |
| `FAILED` | `PENDING` (retry), `PROCESSING` |
| `PROCESSED` | `PENDING` (reprocess) |

- `FAILED` needs an `error`.
- `PROCESSED` sets `processed_at` and clears the error.
- `PENDING` clears the claim.

```json
{"updated": 1, "rejected": 1, "results": [
  {"id": "…", "status": "UPDATED", "from": "PROCESSING", "to": "PROCESSED"},
  {"id": "…", "status": "REJECTED", "error": "cannot go from PENDING to PROCESSED"}]}
```

A per-id `status` of `UNCHANGED` means the profile was already in that state.

## Suggested loop for an agent

1. Research a batch of people from public sources. Submit up to 50 per call, each with sources.
2. `agent_get_raw_profiles {"claim": true, "limit": 20}`.
3. For each profile, interpret it yourself. To update a dashboard contact, send `agent_submit_profile` for the team to approve. Then mark it `PROCESSED`, or `FAILED` with an error.
4. Repeat. If a worker dies, its claims are released after an hour.

## Errors

The API returns a normal PostgREST error (`{"code", "message"}`) when the whole call is refused:

| Cause | Message |
|---|---|
| Missing key | `Missing x-agent-key header` |
| Wrong or revoked key | `Invalid or revoked agent key` |
| Over the daily limit | `Daily limit of N submissions reached` |
| Batch too big | `at most 50 profiles per call` |
| Request too big | `request is N bytes; the limit is 2 MB` |

Problems with a single profile come back inside `results` instead.

## Storage, access and logs

- **Tables:**
  - `agent_raw_profiles` holds one row per version.
  - `agent_raw_profile_events` logs every create, duplicate, rejection, claim and status change, with the key that did it.
  - Each call is also logged in `agent_activity`, shown on the Research page's usage panel.
- **Row-level security is on:**
  - The browser's anonymous role has no direct access.
  - Signed-in team members can read the tables.
  - Agents only reach them through the three functions above.
- **Scale:** indexed by contact, company, normalised profile link, status and collection date, and paged, so 10,000+ profiles need no changes.
