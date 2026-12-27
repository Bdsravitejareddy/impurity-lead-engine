"""Bright Data monthly check: public LinkedIn profiles for buyer contacts; proposals go to the Research page."""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from supabase import create_client  # noqa: E402

from impurity_leads.brightdata import BrightData, run_brightdata_monthly  # noqa: E402

if __name__ == "__main__":
    client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    limit = max(1, min(int(os.environ.get("MONTHLY_LIMIT") or 200), 500))
    summary = run_brightdata_monthly(client, BrightData(os.environ.get("BRIGHTDATA_API_KEY", "")), limit=limit,
                                   out_dir=Path(__file__).resolve().parents[1] / "reports" / "brightdata")
    print({k: v for k, v in summary.items()})
