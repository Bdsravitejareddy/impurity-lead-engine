# Data quality

Updated 2026-12-27 10:43 UTC by the daily guard (`scripts/data_quality.py`).

The guard checks company websites, names, countries, duplicate companies and contacts every day. Safe fixes it applies itself (auto-fixed, each one recorded with the value it replaced); the rest are open for Instinct to research and for the team to approve on the Research page. A dismissed issue is never raised again.

## This run

- Companies with qualified opportunities checked: 113
- Websites re-fetched: 6 (0 could not be fetched and were left alone)
- Websites proposed by Instinct and confirmed by the homepage check: 0
- New issues raised: 11
- Auto-fixed: 0
- Issues closed because the value had already changed: 0
- Write errors: 0

## Issues by kind

| Kind | Open | Proposed | Auto-fixed today | Fixed | Dismissed |
|---|---:|---:|---:|---:|---:|
| COMPANY_NAME | 0 | 0 | 0 | 1 | 0 |
| COMPANY_DOMAIN | 0 | 0 | 0 | 6 | 5 |
| COMPANY_COUNTRY | 0 | 0 | 0 | 4 | 0 |
| DUPLICATE_COMPANY | 0 | 0 | 0 | 7 | 0 |
| CONTACT_WRONG_COMPANY | 0 | 0 | 0 | 3 | 2 |
| CONTACT_EMAIL | 11 | 0 | 0 | 0 | 0 |

## Top open issues

| Company | Kind | Detail |
|---|---|---|
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| JUBILANT GENERICS | CONTACT_EMAIL | Unverified email at jubl.com, which is neither the company website (jubilantgenerics.com) nor names the company; proposed to clear it. |
| GENENTECH | CONTACT_EMAIL | Unverified email at roche.com, which is neither the company website (none on record) nor names the company; proposed to clear it. |
| GENENTECH | CONTACT_EMAIL | Unverified email at roche.com, which is neither the company website (none on record) nor names the company; proposed to clear it. |
| GENENTECH | CONTACT_EMAIL | Unverified email at roche.com, which is neither the company website (none on record) nor names the company; proposed to clear it. |
