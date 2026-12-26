"""Write reports/outreach/{README.md,sends.csv} from logged sends and replies."""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from supabase import create_client  # noqa: E402

from impurity_leads.outreach_report import run_outreach_report  # noqa: E402

if __name__ == "__main__":
    client = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    print(run_outreach_report(client, Path(__file__).resolve().parents[1] / "reports" / "outreach"))
