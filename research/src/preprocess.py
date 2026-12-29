from __future__ import annotations

import json
import math
from dataclasses import dataclass
from datetime import datetime, time
from pathlib import Path

import numpy as np
import pandas as pd

CAPACITY = 5500.0
SLOT_MINUTES = 15
SLOTS_PER_DAY = 96
FREQ = "15min"


@dataclass(frozen=True)
class SplitConfig:
    train_end: str = "2017-03-31"
    valid_end: str = "2017-05-31"
    test_end: str = "2017-08-09"


def _parse_clock(value) -> time:
    if isinstance(value, time):
        return value
    if isinstance(value, datetime):
        return value.time()
    if isinstance(value, (int, float, np.integer, np.floating)) and not pd.isna(value):
        seconds = int(round(float(value) * 86400)) % 86400
        return time(seconds // 3600, (seconds % 3600) // 60, seconds % 60)
    text = str(value).strip()
    if not text:
        return time(0, 0)
    parsed = pd.to_datetime(text)
    return parsed.time()


def load_raw(path: str | Path) -> pd.DataFrame:
    df = pd.read_excel(path, sheet_name="Sheet1", usecols="A:D")
    df.columns = ["parking_lot", "availability", "date", "clock"]
    df = df[df["parking_lot"].astype(str).str.upper().eq("KLCC")].copy()
    df["date"] = pd.to_datetime(df["date"]).dt.normalize()
    df["clock"] = df["clock"].map(_parse_clock)
    df["timestamp"] = pd.to_datetime(df["date"]) + pd.to_timedelta(df["clock"].astype(str))
    df["timestamp"] = df["timestamp"].dt.floor(FREQ)

    status = df["availability"].astype(str).str.strip().str.upper()
    df["status"] = np.where(status.eq("OPEN"), "OPEN", np.where(status.eq("FULL"), "FULL", "NUMERIC"))
    df["availability_raw"] = pd.to_numeric(df["availability"], errors="coerce")
    df.loc[df["status"].eq("FULL"), "availability_raw"] = 0.0
    df.loc[df["status"].eq("OPEN"), "availability_raw"] = np.nan
    return df.sort_values("timestamp").reset_index(drop=True)


def _daily_coverage(df: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for day, group in df.groupby(df["timestamp"].dt.date):
        first = group["timestamp"].min()
        last = group["timestamp"].max()
        expected = int((last - first) / pd.Timedelta(minutes=SLOT_MINUTES)) + 1
        observed = group["timestamp"].nunique()
        rows.append(
            {
                "date": pd.Timestamp(day),
                "first": first,
                "last": last,
                "expected_slots": expected,
                "observed_slots": observed,
                "missing_slots": expected - observed,
            }
        )
    return pd.DataFrame(rows)


def clean_occupancy(df: pd.DataFrame, causal: bool = True) -> tuple[pd.Series, pd.DataFrame, dict]:
    raw = df["availability_raw"].copy()
    quarantine = pd.Series(False, index=df.index)
    reasons: dict[str, pd.Series] = {}

    invalid = raw.notna() & ((raw < 0) | (raw > CAPACITY))
    reasons["outside_capacity"] = invalid
    quarantine |= invalid

    stuck_858 = (
        raw.eq(858)
        & df["timestamp"].between(pd.Timestamp("2017-04-22 00:15"), pd.Timestamp("2017-04-29 11:45"))
    )
    stuck_2825 = (
        raw.eq(2825)
        & df["timestamp"].between(pd.Timestamp("2016-08-27 14:45"), pd.Timestamp("2016-08-29 12:00"))
    )
    reasons["stuck_858"] = stuck_858
    reasons["stuck_2825"] = stuck_2825
    quarantine |= stuck_858 | stuck_2825

    eligible = raw.notna() & ~quarantine
    jump_prev = pd.Series(False, index=df.index)
    jump_curr = pd.Series(False, index=df.index)
    valid_idx = np.flatnonzero(eligible.to_numpy())
    for prev_pos, curr_pos in zip(valid_idx[:-1], valid_idx[1:]):
        prev_i = df.index[prev_pos]
        curr_i = df.index[curr_pos]
        gap = df.at[curr_i, "timestamp"] - df.at[prev_i, "timestamp"]
        if gap <= pd.Timedelta(minutes=30) and abs(raw.at[curr_i] - raw.at[prev_i]) > 3000:
            jump_prev.loc[prev_i] = True
            jump_curr.loc[curr_i] = True
    reasons["extreme_jump"] = jump_prev | jump_curr
    quarantine |= reasons["extreme_jump"]

    cleaned = raw.mask(quarantine)
    # Collapse possible duplicate 15-minute bins after clock normalisation.
    numeric = (
        pd.DataFrame({"timestamp": df["timestamp"], "availability": cleaned})
        .dropna()
        .groupby("timestamp", as_index=True)["availability"]
        .mean()
        .sort_index()
    )
    full_index = pd.date_range(df["timestamp"].min(), df["timestamp"].max(), freq=FREQ)
    availability = numeric.reindex(full_index)
    availability.index.name = "timestamp"

    interpolated = pd.Series(False, index=full_index)
    for _, group in availability.groupby(availability.index.date):
        filled = group.interpolate(
            method="time",
            limit=2,
            limit_direction="forward" if causal else "both",
        )
        interpolated.loc[group.index] = filled.notna() & group.isna()
        availability.loc[group.index] = filled

    occupancy = (1.0 - availability / CAPACITY).clip(0.0, 1.0)
    occupancy.name = "occupancy"

    daily = _daily_coverage(df)
    full_expected = len(full_index)
    full_missing = int(availability.isna().sum())
    daily_missing = int(daily["missing_slots"].sum())
    daily_expected = int(daily["expected_slots"].sum())

    quality = {
        "rows_total": int(len(df)),
        "rows_numeric": int(df["status"].eq("NUMERIC").sum()),
        "rows_open": int(df["status"].eq("OPEN").sum()),
        "rows_full": int(df["status"].eq("FULL").sum()),
        "timestamp_min": str(df["timestamp"].min()),
        "timestamp_max": str(df["timestamp"].max()),
        "days_observed": int(daily["date"].nunique()),
        "days_missing_entirely": int((df["timestamp"].max().normalize() - df["timestamp"].min().normalize()).days + 1 - daily["date"].nunique()),
        "daily_grid_expected": daily_expected,
        "daily_grid_missing": daily_missing,
        "daily_grid_missing_rate": daily_missing / daily_expected,
        "full_grid_expected": full_expected,
        "full_grid_missing": full_missing,
        "full_grid_missing_rate": full_missing / full_expected,
        "interpolated_slots": int(interpolated.sum()),
        "interpolation_mode": "causal_forward" if causal else "bidirectional_offline",
        "quarantined_points": int(quarantine.sum()),
        "quarantine_reasons": {key: int(mask.sum()) for key, mask in reasons.items()},
        "capacity": CAPACITY,
        "occupancy_mean": float(occupancy.mean()),
        "occupancy_median": float(occupancy.median()),
        "occupancy_p95": float(occupancy.quantile(0.95)),
        "occupancy_max": float(occupancy.max()),
    }
    return occupancy, daily, quality


def _calendar_features(target_index: pd.DatetimeIndex, start: pd.Timestamp) -> pd.DataFrame:
    slot = target_index.hour * 4 + target_index.minute // 15
    day_angle = 2 * np.pi * slot / SLOTS_PER_DAY
    dow = target_index.day_of_week.to_numpy()
    year_angle = 2 * np.pi * (target_index.day_of_year.to_numpy() - 1) / 365.25
    trend = (target_index - start).total_seconds().to_numpy() / (86400 * 30.0)

    data: dict[str, np.ndarray] = {}
    for order in range(1, 5):
        data[f"slot_sin_{order}"] = np.sin(order * day_angle)
        data[f"slot_cos_{order}"] = np.cos(order * day_angle)
    for day in range(7):
        data[f"dow_{day}"] = (dow == day).astype(float)
    data["weekend"] = (dow >= 5).astype(float)
    data["year_sin"] = np.sin(year_angle)
    data["year_cos"] = np.cos(year_angle)
    data["trend"] = trend
    return pd.DataFrame(data, index=target_index)


def build_dataset(occ: pd.Series, horizon: int, split: SplitConfig) -> pd.DataFrame:
    if horizon < 1 or horizon > SLOTS_PER_DAY:
        raise ValueError(f"horizon must be between 1 and {SLOTS_PER_DAY} slots")
    start = occ.index.min()
    target_index = occ.index + pd.Timedelta(minutes=SLOT_MINUTES * horizon)
    target = occ.reindex(target_index).to_numpy()

    data = pd.DataFrame(index=occ.index)
    data["target"] = target
    data["occ_t"] = occ
    data["occ_t_1"] = occ.shift(1)
    data["occ_t_3"] = occ.shift(3)
    data["occ_t_15"] = occ.shift(15)
    data["occ_t_95"] = occ.shift(95)
    data["occ_t_671"] = occ.shift(671)
    data["yesterday_same_slot"] = occ.shift(SLOTS_PER_DAY - horizon)
    data["lastweek_same_slot"] = occ.shift(SLOTS_PER_DAY * 7 - horizon)

    for window in (4, 16, 96):
        rolling = occ.rolling(window)
        data[f"roll_mean_{window}"] = rolling.mean()
        data[f"roll_std_{window}"] = rolling.std(ddof=0)

    calendar = _calendar_features(target_index, start)
    calendar.index = occ.index
    data = pd.concat([data, calendar], axis=1)
    data["horizon"] = horizon
    data["target_time"] = target_index

    required = data.drop(columns=["target_time"]).columns
    data = data.dropna(subset=required).copy()
    data = data[data["target"].between(0, 1)]

    train_end = pd.Timestamp(split.train_end) + pd.Timedelta(days=1) - pd.Timedelta(minutes=SLOT_MINUTES)
    valid_end = pd.Timestamp(split.valid_end) + pd.Timedelta(days=1) - pd.Timedelta(minutes=SLOT_MINUTES)
    test_end = pd.Timestamp(split.test_end) + pd.Timedelta(days=1) - pd.Timedelta(minutes=SLOT_MINUTES)
    data["split"] = np.select(
        [data["target_time"] <= train_end, data["target_time"] <= valid_end, data["target_time"] <= test_end],
        ["train", "validation", "test"],
        default="excluded",
    )
    return data[data["split"].ne("excluded")].copy()


def save_processed(occ: pd.Series, daily: pd.DataFrame, quality: dict, output_dir: str | Path) -> None:
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    frame = pd.DataFrame({"occupancy": occ})
    frame["availability"] = (1.0 - occ) * CAPACITY
    frame.to_csv(out / "processed_occupancy.csv", index_label="timestamp")
    daily.to_csv(out / "daily_coverage.csv", index=False)
    with (out / "data_quality.json").open("w", encoding="utf-8") as handle:
        json.dump(quality, handle, indent=2, ensure_ascii=False)
