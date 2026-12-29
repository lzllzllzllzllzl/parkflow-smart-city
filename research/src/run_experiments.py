from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from evaluate import run_experiments, save_results
from preprocess import SplitConfig, clean_occupancy, load_raw, save_processed


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the KLCC SAE-CRB experiments.")
    parser.add_argument("--data", required=True, help="Path to parking-klcc-2016-2017.xlsx")
    parser.add_argument("--output", required=True, help="Output directory")
    parser.add_argument("--horizons", nargs="+", type=int, default=[1, 4, 8, 12])
    args = parser.parse_args()

    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)

    raw = load_raw(args.data)
    occupancy, daily, quality = clean_occupancy(raw)
    save_processed(occupancy, daily, quality, output)

    results = run_experiments(occupancy, SplitConfig(), tuple(args.horizons))
    save_results(results, output)

    print(json.dumps({"data_quality": quality, "experiment_summary": json.loads((output / "experiment_summary.json").read_text())}, indent=2))


if __name__ == "__main__":
    main()
