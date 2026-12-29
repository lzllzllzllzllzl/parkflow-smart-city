from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

import pandas as pd

from evaluate import run_experiments, save_results
from models import FEATURE_GROUPS
from preprocess import CAPACITY, SLOT_MINUTES, SplitConfig, clean_occupancy, load_raw


def _json_safe(value):
    if isinstance(value, dict):
        return {str(key): _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    if isinstance(value, (pd.Timestamp,)):
        return value.isoformat()
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if hasattr(value, "item"):
        return _json_safe(value.item())
    return value


def _records(frame: pd.DataFrame) -> list[dict]:
    return _json_safe(frame.to_dict(orient="records"))


def _web_artifact(artifact: dict) -> dict:
    output = dict(artifact)
    if "ridge_weight" in output:
        output["ridgeWeight"] = output.pop("ridge_weight")
    return output


def export_browser_assets(
    data_path: str | Path,
    output_dir: str | Path,
    web_dir: str | Path,
) -> dict:
    data_path = Path(data_path)
    output_dir = Path(output_dir)
    web_dir = Path(web_dir)
    web_dir.mkdir(parents=True, exist_ok=True)

    raw = load_raw(data_path)
    occupancy, daily, quality = clean_occupancy(raw)
    results = run_experiments(occupancy, SplitConfig(), (1, 4, 8, 12))
    save_results(results, output_dir)

    occupancy_doc = {
        "schemaVersion": 2,
        "capacity": CAPACITY,
        "slotMinutes": SLOT_MINUTES,
        "timestampSemantics": "naive_local",
        "start": occupancy.index.min().isoformat(),
        "end": occupancy.index.max().isoformat(),
        "values": [None if pd.isna(value) else float(value) for value in occupancy.to_numpy()],
    }

    first_artifact = results["artifacts"]["1"]["sae"]
    model_doc = {
        "schemaVersion": 2,
        "capacity": CAPACITY,
        "slotMinutes": SLOT_MINUTES,
        "timestampSemantics": "naive_local",
        "featureReferenceStart": occupancy.index.min().isoformat(),
        "featureNames": FEATURE_GROUPS["full"],
        "conformalConfig": {
            "levels": [0.8, 0.9, 0.95],
            "regimeEdges": first_artifact["conformal"]["regimeEdges"],
            "scaleFloor": first_artifact["conformal"]["scaleFloor"],
            "minRegimeSamples": first_artifact["conformal"]["minRegimeSamples"],
        },
        "horizons": {
            horizon: {name: _web_artifact(artifact) for name, artifact in models.items()}
            for horizon, models in results["artifacts"].items()
        },
        "evaluation": {
            "trainEnd": "2017-03-31T23:45:00",
            "validationEnd": "2017-05-31T23:45:00",
            "testEnd": "2017-08-09T23:45:00",
            "maseScale": results["mase_scale"],
        },
        "source": {
            "name": data_path.name,
            "sha256": hashlib.sha256(data_path.read_bytes()).hexdigest(),
            "rawRows": quality["rows_total"],
        },
    }

    evaluation_doc = {
        "schemaVersion": 2,
        "protocol": {
            "splitBasis": "target_time",
            "tuningCalibrationSplit": 0.6,
            "interpolationMode": quality["interpolation_mode"],
            "rollingOriginFolds": 3,
        },
        "dataQuality": quality,
        "metrics": _records(results["metrics"]),
        "intervals": _records(results["intervals"]),
        "alerts": _records(results["alerts"]),
        "ablations": _records(results["ablations"]),
        "bootstrap": _records(results["bootstrap"]),
        "evaluationSlices": _records(results["evaluation_slices"]),
        "rollingValidation": _records(results["rolling_validation"]),
        "testOrigins": {
            str(horizon): [timestamp.isoformat() for timestamp in frame["origin"]]
            for horizon, frame in results["predictions"].items()
        },
        "testRowsByHorizon": {
            str(horizon): int(len(frame))
            for horizon, frame in results["predictions"].items()
        },
        "defaultDate": "2017-06-26",
        "limitations": [
            "Historical replay, not a live sensor feed.",
            "One aggregate KLCC car park only; P-02 and P-03 remain simulated.",
            "No weather, holiday, event, queue-length, or adjacent-lot features are available yet.",
            "Short gaps use causal forward interpolation; leading gaps remain missing.",
            "Guidance alerts are decision support, not a trained intervention policy.",
            "Rolling-origin validation covers three expanding-window folds within the available history.",
            "Conformal coverage is below nominal under the observed time shift; intervals require monitoring and recalibration.",
        ],
    }

    for name, document in (
        ("klcc-occupancy.json", occupancy_doc),
        ("sae-crb.json", model_doc),
        ("klcc-evaluation.json", evaluation_doc),
    ):
        with (web_dir / name).open("w", encoding="utf-8") as handle:
            json.dump(_json_safe(document), handle, ensure_ascii=False, separators=(",", ":"))

    return {
        "occupancySlots": len(occupancy_doc["values"]),
        "horizons": sorted(results["artifacts"].keys()),
        "webDir": str(web_dir),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export SAE-CRB browser inference assets.")
    parser.add_argument("--data", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--web-dir", required=True)
    args = parser.parse_args()
    print(json.dumps(export_browser_assets(args.data, args.output, args.web_dir), indent=2))


if __name__ == "__main__":
    main()
