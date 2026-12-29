from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from evaluate import build_evaluation_slices, regression_metrics, rolling_origin_validation


class EvaluationTests(unittest.TestCase):
    def test_regression_metrics_include_wape(self) -> None:
        metrics = regression_metrics(
            np.asarray([0.1, 0.2]),
            np.asarray([0.15, 0.18]),
            0.05,
        )
        self.assertAlmostEqual(metrics["wape_percent"], 0.07 / 0.3 * 100)

    def test_evaluation_slices_cover_time_week_and_occupancy(self) -> None:
        origins = pd.date_range("2017-01-03", periods=48, freq="15min")
        frame = pd.DataFrame(
            {
                "origin": origins,
                "actual": np.linspace(0.2, 0.9, len(origins)),
                "origin_occupancy": np.linspace(0.2, 0.9, len(origins)),
                "sae": np.linspace(0.21, 0.89, len(origins)),
            }
        )
        slices = build_evaluation_slices({1: frame}, 0.05)

        self.assertIn("time_of_day", set(slices["slice_type"]))
        self.assertIn("week_type", set(slices["slice_type"]))
        self.assertIn("occupancy_regime", set(slices["slice_type"]))
        self.assertTrue((slices["wape_percent"] >= 0).all())

    def test_rolling_origin_validation_returns_multiple_folds(self) -> None:
        index = pd.date_range("2016-06-01", "2017-03-01", freq="15min")
        values = 0.35 + 0.25 * np.sin(np.arange(len(index)) * 2 * np.pi / 96)
        series = pd.Series(values, index=index)
        rolling = rolling_origin_validation(series, (1, 4))

        self.assertGreaterEqual(rolling["fold"].nunique(), 2)
        self.assertIn("wape_percent", rolling.columns)
        self.assertTrue((rolling["mae_pp"] >= 0).all())


if __name__ == "__main__":
    unittest.main()
