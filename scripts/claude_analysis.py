"""Export leads for Claude to analyse and import its analyses. See impurity_leads.lead_analysis."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from impurity_leads.lead_analysis import main  # noqa: E402

raise SystemExit(main())
