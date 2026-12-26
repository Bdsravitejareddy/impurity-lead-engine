# Data quality

Updated 2026-12-26 15:18 UTC by the daily guard (`scripts/data_quality.py`).

The guard checks company websites, names, countries, duplicate companies and contacts every day. Safe fixes it applies itself (auto-fixed, each one recorded with the value it replaced); the rest are open for Instinct to research and for the team to approve on the Research page. A dismissed issue is never raised again.

## This run

- Companies with qualified opportunities checked: 112
- Websites re-fetched: 40 (8 could not be fetched and were left alone)
- Websites proposed by Instinct and confirmed by the homepage check: 0
- New issues raised: 16
- Auto-fixed: 5
- Issues closed because the value had already changed: 0
- Write errors: 0

## Issues by kind

| Kind | Open | Proposed | Auto-fixed today | Fixed | Dismissed |
|---|---:|---:|---:|---:|---:|
| COMPANY_NAME | 0 | 0 | 0 | 0 | 0 |
| COMPANY_DOMAIN | 4 | 0 | 5 | 0 | 0 |
| COMPANY_COUNTRY | 0 | 4 | 0 | 0 | 0 |
| DUPLICATE_COMPANY | 7 | 0 | 0 | 0 | 0 |
| CONTACT_WRONG_COMPANY | 1 | 0 | 0 | 0 | 0 |
| CONTACT_EMAIL | 0 | 0 | 0 | 0 | 0 |

## Top open issues

| Company | Kind | Detail |
|---|---|---|
| Dr. Reddy's Laboratories Limited | COMPANY_DOMAIN | The homepage of drreddys.com answered but does not name the company in its title; confirm or replace the website. |
| Hoffmann-La Roche | COMPANY_DOMAIN | The homepage of roche.com answered but redirects to a host without the company's name; confirm or replace the website. |
| JUBILANT GENERICS | COMPANY_DOMAIN | jubl.com contains none of the company's distinctive words (jubilant); confirm or replace the website. |
| HERITAGE PHARMS INC | CONTACT_WRONG_COMPANY | Email is at mail.polimi.it (academic) and no source affiliation names the company; likely a researcher attached to the wrong company. |
| Vertex Pharmaceuticals Incorporated | COMPANY_DOMAIN | The homepage of vrtx.com answered but redirects to a host without the company's name; confirm or replace the website. |
| SUN PHARM INDS (IN) | DUPLICATE_COMPANY | 'SUN PHARM INDS (IN)' and 'Sun Pharmaceutical Industries Limited' look like one company (same distinctive words (sun)); merge the smaller row into the one with… |
| AbbVie (prior sponsor, Abbott) | DUPLICATE_COMPANY | 'AbbVie (prior sponsor, Abbott)' and 'AbbVie' look like one company (same distinctive words (abbvie)); merge the smaller row into the one with more opportuniti… |
| RITEDOSE CORP | DUPLICATE_COMPANY | 'RITEDOSE CORP' and 'The Ritedose Corporation' look like one company (same distinctive words (ritedose)); merge the smaller row into the one with more opportun… |
| HETERO LABS LTD III | DUPLICATE_COMPANY | 'HETERO LABS LTD III' and 'HETERO LABS' look like one company (same distinctive words (hetero)); merge the smaller row into the one with more opportunities and… |
| HETERO LABS LTD V | DUPLICATE_COMPANY | 'HETERO LABS LTD V' and 'HETERO LABS' look like one company (same distinctive words (hetero)); merge the smaller row into the one with more opportunities and c… |
| HETERO LABS LTD VI | DUPLICATE_COMPANY | 'HETERO LABS LTD VI' and 'HETERO LABS' look like one company (same distinctive words (hetero)); merge the smaller row into the one with more opportunities and … |
| HERITAGE LIFE | DUPLICATE_COMPANY | 'HERITAGE LIFE' and 'HERITAGE PHARMS INC' look like one company (same distinctive words (heritage)); merge the smaller row into the one with more opportunities… |
