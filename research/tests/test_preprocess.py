from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from preprocess import SplitConfig, build_dataset, clean_occupancy


class PreprocessTests(unittest.TestCase):
    def test_horizon_is_bounded(self) -> None:
        index = pd.date_range("2017-01-01", periods=1000, freq="15min")
        series = pd.Series(np.linspace(0.2, 0.8, len(index)), index=index)
        with self.assertRaises(ValueError):
            build_dataset(series, 97, SplitConfig())

    def test_split_uses_target_time_without_boundary_overlap(self) -> None:
        index = pd.date_range("2017-03-01", "2017-04-03 23:45", freq="15min")
        series = pd.Series(np.linspace(0.2, 0.8, len(index)), index=index)
        split = SplitConfig("2017-03-31", "2017-04-01", "2017-04-02")
        data = build_dataset(series, 12, split)

        train_end = pd.Timestamp("2017-03-31 23:45")
        valid_end = pd.Timestamp("2017-04-01 23:45")
        test_end = pd.Timestamp("2017-04-02 23:45")

        self.assertTrue((data.loc[data["split"].eq("train"), "target_time"] <= train_end).all())
        self.assertTrue((data.loc[data["split"].eq("validation"), "target_time"] > train_end).all())
        self.assertTrue((data.loc[data["split"].eq("validation"), "target_time"] <= valid_end).all())
        self.assertTrue((data.loc[data["split"].eq("test"), "target_time"] > valid_end).all())
        self.assertTrue((data.loc[data["split"].eq("test"), "target_time"] <= test_end).all())

    def test_causal_interpolation_does_not_backfill_leading_gap(self) -> None:
        frame = pd.DataFrame(
            {
                "timestamp": pd.date_range("2017-01-01 00:00", periods=3, freq="15min"),
                "availability_raw": [np.nan, 100.0, 300.0],
                "status": ["OPEN", "NUMERIC", "NUMERIC"],
            }
        )
        occupancy, _daily, quality = clean_occupancy(frame, causal=True)

        self.assertTrue(pd.isna(occupancy.iloc[0]))
        self.assertAlmostEqual(occupancy.iloc[1], 1 - 100 / 5500)
        self.assertEqual(quality["interpolation_mode"], "causal_forward")


if __name__ == "__main__":
    unittest.main()
