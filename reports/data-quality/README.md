# Data quality

Updated 2026-12-28 12:27 UTC by the daily guard (`scripts/data_quality.py`).

The guard checks company websites, names, countries, duplicate companies and contacts every day. Safe fixes it applies itself (auto-fixed, each one recorded with the value it replaced); the rest are open for Instinct to research and for the team to approve on the Research page. A dismissed issue is never raised again.

## This run

- Companies with qualified opportunities checked: 113
- Websites re-fetched: 3 (0 could not be fetched and were left alone)
- Websites proposed by Instinct and confirmed by the homepage check: 0
- New issues raised: 1
- Auto-fixed: 0
- Issues closed because the value had already changed: 0
- Write errors: 0

## Issues by kind

| Kind | Open | Proposed | Auto-fixed today | Fixed | Dismissed |
|---|---:|---:|---:|---:|---:|
| COMPANY_NAME | 0 | 0 | 0 | 2 | 0 |
| COMPANY_DOMAIN | 0 | 0 | 0 | 8 | 5 |
| COMPANY_COUNTRY | 0 | 0 | 0 | 4 | 0 |
| DUPLICATE_COMPANY | 1 | 0 | 0 | 7 | 0 |
| CONTACT_WRONG_COMPANY | 0 | 3 | 0 | 3 | 2 |
| CONTACT_EMAIL | 0 | 0 | 0 | 11 | 0 |

## Top open issues

| Company | Kind | Detail |
|---|---|---|
| AVET LIFESCIENCES | DUPLICATE_COMPANY | 'AVET LIFESCIENCES' and 'Avet Pharmaceuticals' look like one company (same distinctive words (avet)); merge the smaller row into the one with more opportunitie… |
