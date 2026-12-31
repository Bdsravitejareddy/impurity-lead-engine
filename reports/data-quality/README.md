# Data quality

Updated 2026-12-31 11:35 UTC by the daily guard (`scripts/data_quality.py`).

The guard checks company websites, names, countries, duplicate companies and contacts every day. Safe fixes it applies itself (auto-fixed, each one recorded with the value it replaced); the rest are open for Instinct to research and for the team to approve on the Research page. A dismissed issue is never raised again.

## This run

- Companies with qualified opportunities checked: 114
- Websites re-fetched: 0 (0 could not be fetched and were left alone)
- Websites proposed by Instinct and confirmed by the homepage check: 0
- New issues raised: 0
- Auto-fixed: 0
- Issues closed because the value had already changed: 0
- Write errors: 0

## Issues by kind

| Kind | Open | Proposed | Auto-fixed today | Fixed | Dismissed |
|---|---:|---:|---:|---:|---:|
| COMPANY_NAME | 0 | 0 | 0 | 2 | 0 |
| COMPANY_DOMAIN | 0 | 0 | 0 | 8 | 5 |
| COMPANY_COUNTRY | 0 | 0 | 0 | 4 | 0 |
| DUPLICATE_COMPANY | 0 | 1 | 0 | 7 | 0 |
| CONTACT_WRONG_COMPANY | 0 | 3 | 0 | 3 | 2 |
| CONTACT_EMAIL | 0 | 0 | 0 | 11 | 0 |

## Top open issues

No open issues.
