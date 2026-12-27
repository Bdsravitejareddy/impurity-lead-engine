# Bright Data trial

Run 2026-12-27 07:25 UTC by `scripts/brightdata_trial.py`. Counts only; no names (public repo).

Public LinkedIn profile data from Bright Data, collected by URL on Bright Data's own systems, without any LinkedIn account.
Tried on contacts whose title and company we already hold, to see how often each field comes back and whether it agrees.

## Coverage

- Profiles asked for: 20
- Returned: 20 of 20 (100%)
- Errors (private, removed or blocked): 0

| Field | Filled |
|---|---:|
| name | 20 of 20 (100%) |
| position | 0 of 20 (0%) |
| current company | 20 of 20 (100%) |
| about | 7 of 20 (35%) |
| experience | 0 of 20 (0%) |
| education | 17 of 20 (85%) |
| certifications | 3 of 20 (15%) |
| languages | 6 of 20 (30%) |
| publications | 5 of 20 (25%) |

## Agreement with what we hold

- Current title agrees: 0
- Current company agrees: 18 of 20 (90%)

Disagreement can mean either side is out of date (a job change since we recorded them).

Stored as raw profiles (PENDING, nothing applied to contacts): {'NEW_VERSION': 1, 'CREATED': 19}
