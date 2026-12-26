"""Daily data-quality guard: auto-fix safe data problems, log the rest to data_issues,
and write reports/data-quality/README.md."""

import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from supabase import create_client  # noqa: E402

from impurity_leads.data_quality import run_data_quality  # noqa: E402

if __name__ == "__main__":
    client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    summary = run_data_quality(
        client,
        out_dir=Path(__file__).resolve().parents[1] / "reports" / "data-quality",
        user_agent=os.environ.get("CRAWLER_USER_AGENT") or "SVAK-Impurity-Lead-Research/0.1",
    )
    print(json.dumps(summary, indent=2, default=str))
