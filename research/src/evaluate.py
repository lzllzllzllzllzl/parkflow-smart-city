from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

from models import (
    FEATURE_GROUPS,
    ForecastResult,
    baseline_forecasts,
    baseline_validation,
    apply_conformal_calibrator,
    ensemble_forecast,
    fit_conformal_calibrator,
    fit_ridge,
    momentum_forecast,
)
from preprocess import CAPACITY, SLOT_MINUTES, SplitConfig, build_dataset


def _safe_r2(y: np.ndarray, pred: np.ndarray) -> float:
    sst = float(np.sum((y - y.mean()) ** 2))
    if sst <= 1e-15:
        return float("nan")
    return float(1.0 - np.sum((y - pred) ** 2) / sst)


def regression_metrics(y: np.ndarray, pred: np.ndarray, mase_scale: float) -> dict[str, float]:
    error = y - pred
    mae = float(np.mean(np.abs(error)))
    rmse = float(np.sqrt(np.mean(error**2)))
    smape = float(np.mean(2.0 * np.abs(error) / (np.abs(y) + np.abs(pred) + 1e-12)) * 100.0)
    wape = float(np.sum(np.abs(error)) / max(np.sum(np.abs(y)), 1e-12) * 100.0)
    peak = y >= 0.85
    return {
        "mae_pp": mae * 100.0,
        "rmse_pp": rmse * 100.0,
        "mae_spaces": mae * CAPACITY,
        "rmse_spaces": rmse * CAPACITY,
        "smape_percent": smape,
        "wape_percent": wape,
        "mase": mae / mase_scale if mase_scale > 0 else float("nan"),
        "r2": _safe_r2(y, pred),
        "peak_mae_pp": float(np.mean(np.abs(error[peak])) * 100.0) if peak.any() else float("nan"),
        "n": int(len(y)),
    }


def _future_event(occ: pd.Series, origin: pd.Timestamp, horizon: int, threshold: float = 0.90) -> tuple[bool, pd.Timestamp | None]:
    end = origin + pd.Timedelta(minutes=SLOT_MINUTES * horizon)
    future = occ.loc[origin + pd.Timedelta(minutes=SLOT_MINUTES) : end]
    if future.empty:
        return False, None
    hits = future[future >= threshold]
    if hits.empty:
        return False, None
    return True, hits.index[0]


def select_alert_threshold(
    occ: pd.Series,
    validation: pd.DataFrame,
    scores: np.ndarray,
    horizon: int,
    threshold: float = 0.90,
) -> float:
    events = np.asarray(
        [_future_event(occ, origin, horizon, threshold)[0] for origin in validation.index],
        dtype=bool,
    )
    candidates = np.linspace(0.50, 1.00, 101)
    best_threshold = 0.90
    best_f1 = -1.0
    best_precision = -1.0
    for value in candidates:
        alerts = scores >= value
        tp = int(np.sum(alerts & events))
        fp = int(np.sum(alerts & ~events))
        fn = int(np.sum(~alerts & events))
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
        if f1 > best_f1 + 1e-12 or (abs(f1 - best_f1) <= 1e-12 and precision > best_precision):
            best_f1 = f1
            best_precision = precision
            best_threshold = float(value)
    return best_threshold


def alert_metrics(
    occ: pd.Series,
    test: pd.DataFrame,
    scores: np.ndarray,
    horizon: int,
    threshold: float = 0.90,
    event_threshold: float = 0.90,
) -> dict[str, float]:
    events = []
    event_times = []
    for origin in test.index:
        event, event_time = _future_event(occ, origin, horizon, event_threshold)
        events.append(event)
        event_times.append(event_time)
    events = np.asarray(events, dtype=bool)
    alerts = scores >= threshold
    tp = int(np.sum(alerts & events))
    fp = int(np.sum(alerts & ~events))
    fn = int(np.sum(~alerts & events))
    tn = int(np.sum(~alerts & ~events))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    lead_times = [
        (event_time - origin).total_seconds() / 60.0
        for origin, event_time, alert, event in zip(test.index, event_times, alerts, events)
        if alert and event and event_time is not None
    ]
    days = test.index.normalize().nunique()
    return {
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
        "false_alarms_per_day": fp / days if days else 0.0,
        "median_lead_minutes": float(np.median(lead_times)) if lead_times else float("nan"),
        "event_rate": float(events.mean()),
        "alert_rate": float(alerts.mean()),
    }


def alert_ensemble_forecast(
    occ: pd.Series,
    validation: pd.DataFrame,
    test: pd.DataFrame,
    ridge: ForecastResult,
    momentum: ForecastResult,
    horizon: int,
) -> ForecastResult:
    best_weight = 0.0
    best_threshold = 0.90
    best_f1 = -1.0
    best_precision = -1.0
    best_valid = None
    for weight in np.linspace(0.0, 1.0, 21):
        pred_valid = np.clip(weight * ridge.validation + (1.0 - weight) * momentum.validation, 0.0, 1.0)
        threshold = select_alert_threshold(occ, validation, pred_valid, horizon)
        scores = alert_metrics(occ, validation, pred_valid, horizon, threshold)
        if scores["f1"] > best_f1 + 1e-12 or (
            abs(scores["f1"] - best_f1) <= 1e-12 and scores["precision"] > best_precision
        ):
            best_f1 = scores["f1"]
            best_precision = scores["precision"]
            best_weight = float(weight)
            best_threshold = threshold
            best_valid = pred_valid
    pred_test = np.clip(best_weight * ridge.test + (1.0 - best_weight) * momentum.test, 0.0, 1.0)
    return ForecastResult(
        name="sae_alert",
        validation=best_valid,
        test=pred_test,
        metadata={
            "ridge_weight": best_weight,
            "alert_threshold": best_threshold,
            "validation_alert_f1": best_f1,
            "validation_alert_precision": best_precision,
        },
        artifact={
            "kind": "sae_alert",
            "ridge_weight": float(best_weight),
            "alert_threshold": float(best_threshold),
        },
    )


def predict_frame(name: str, frame: pd.DataFrame, artifact: dict, horizon: int) -> np.ndarray:
    if name == "persistence":
        pred = frame["occ_t"].to_numpy(dtype=float)
    elif name == "seasonal_yesterday":
        pred = frame["yesterday_same_slot"].to_numpy(dtype=float)
    elif name == "seasonal_lastweek":
        pred = frame["lastweek_same_slot"].to_numpy(dtype=float)
    elif name == "damped_momentum":
        beta = float(artifact["beta"])
        pred = (
            frame["occ_t"].to_numpy(dtype=float)
            + beta * (frame["occ_t"] - frame["occ_t_3"]).to_numpy(dtype=float) / 3.0 * horizon
        )
    elif name in {"ridge", "sae", "sae_alert"}:
        features = FEATURE_GROUPS["full"]
        x = frame[features].to_numpy(dtype=float)
        mean = np.asarray(artifact["mean"], dtype=float)
        scale = np.asarray(artifact["scale"], dtype=float)
        coef = np.asarray(artifact["coef"], dtype=float)
        ridge = np.clip(
            float(artifact["intercept"]) + ((x - mean) / scale) @ coef,
            0.0,
            1.0,
        )
        if name == "ridge":
            pred = ridge
        else:
            beta = float(artifact["beta"])
            momentum = np.clip(
                frame["occ_t"].to_numpy(dtype=float)
                + beta * (frame["occ_t"] - frame["occ_t_3"]).to_numpy(dtype=float) / 3.0 * horizon,
                0.0,
                1.0,
            )
            weight = float(artifact["ridge_weight"])
            pred = weight * ridge + (1.0 - weight) * momentum
    else:
        raise ValueError(f"Unsupported model: {name}")
    return np.clip(pred, 0.0, 1.0)


def evaluate_horizon(
    occ: pd.Series,
    horizon: int,
    split: SplitConfig,
    mase_scale: float,
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame, dict]:
    data = build_dataset(occ, horizon, split)
    train = data[data["split"].eq("train")]
    validation = data[data["split"].eq("validation")]
    test = data[data["split"].eq("test")]
    if validation.empty:
        raise ValueError("Validation period is empty after target-time splitting")

    calibration_start = int(len(validation) * 0.6)
    tuning = validation.iloc[:calibration_start]
    calibration = validation.iloc[calibration_start:]
    if tuning.empty or calibration.empty:
        raise ValueError("Validation must contain both tuning and calibration rows")

    y_tuning = tuning["target"].to_numpy(dtype=float)
    y_calibration = calibration["target"].to_numpy(dtype=float)
    y_test = test["target"].to_numpy(dtype=float)

    val_baselines = baseline_validation(tuning)
    test_baselines = baseline_forecasts(test)
    models: dict[str, ForecastResult] = {}
    for name in ("persistence", "seasonal_yesterday", "seasonal_lastweek"):
        models[name] = ForecastResult(name, val_baselines[name], test_baselines[name], {})

    momentum = momentum_forecast(train, tuning, test, horizon)
    models["damped_momentum"] = momentum

    ridge = fit_ridge(train, tuning, test, FEATURE_GROUPS["full"])
    models["ridge"] = ridge
    models["sae"] = ensemble_forecast(ridge, momentum, y_tuning)
    models["sae_alert"] = alert_ensemble_forecast(occ, tuning, test, ridge, momentum, horizon)

    metric_rows = []
    interval_rows = []
    alert_rows = []
    artifacts = {}
    prediction_frame = pd.DataFrame(
        {
            "target_time": test["target_time"].to_numpy(),
            "actual": y_test,
            "origin_occupancy": test["occ_t"].to_numpy(dtype=float),
        },
        index=test.index,
    )
    prediction_frame.index.name = "origin"

    for name, result in models.items():
        row = {"horizon": horizon, "model": name}
        row.update(regression_metrics(y_test, result.test, mase_scale))
        row.update(result.metadata)
        metric_rows.append(row)
        prediction_frame[name] = result.test

        point_artifact = result.artifact or {"kind": name}
        if name in {"sae", "sae_alert"}:
            prediction_artifact = {
                **models["ridge"].artifact,
                **models["damped_momentum"].artifact,
                "ridge_weight": point_artifact["ridge_weight"],
            }
        else:
            prediction_artifact = point_artifact
        calibration_pred = predict_frame(name, calibration, prediction_artifact, horizon)
        calibrator = fit_conformal_calibrator(
            y_calibration,
            calibration_pred,
            calibration["occ_t"].to_numpy(dtype=float),
            calibration["roll_std_16"].to_numpy(dtype=float),
        )
        bounds = {
            level: apply_conformal_calibrator(
                calibrator,
                result.test,
                test["occ_t"].to_numpy(dtype=float),
                test["roll_std_16"].to_numpy(dtype=float),
                level,
            )
            for level in (0.8, 0.9, 0.95)
        }
        for level, bound in bounds.items():
            covered = (y_test >= bound["lower"]) & (y_test <= bound["upper"])
            interval_rows.append(
                {
                    "horizon": horizon,
                    "model": name,
                    "nominal_level": level,
                    "empirical_coverage": float(covered.mean()),
                    "average_width_pp": float(np.mean(bound["upper"] - bound["lower"]) * 100.0),
                    "average_width_spaces": float(np.mean(bound["upper"] - bound["lower"]) * CAPACITY),
                }
            )
            if level == 0.90:
                prediction_frame[f"{name}_lower90"] = bound["lower"]
                prediction_frame[f"{name}_upper90"] = bound["upper"]

        alert_threshold = select_alert_threshold(occ, tuning, result.validation, horizon)
        alert = alert_metrics(occ, test, result.test, horizon, alert_threshold)
        prediction_frame[f"{name}_warn"] = result.test >= alert_threshold
        alert_rows.append({"horizon": horizon, "model": name, "threshold": alert_threshold, **alert})
        point_artifact = result.artifact or {"kind": name}
        artifacts[name] = {
            **point_artifact,
            "alertThreshold": float(alert_threshold),
            "conformal": calibrator,
        }

    ablation_rows = []
    for group_name, features in FEATURE_GROUPS.items():
        result = fit_ridge(train, tuning, test, features)
        row = {"horizon": horizon, "feature_group": group_name}
        row.update(regression_metrics(y_test, result.test, mase_scale))
        row.update(result.metadata)
        ablation_rows.append(row)
    sae_row = next(row for row in metric_rows if row["model"] == "sae")
    ablation_rows.append({"horizon": horizon, "feature_group": "sae_ensemble", **{k: v for k, v in sae_row.items() if k not in {"horizon", "model"}}})

    return (
        pd.DataFrame(metric_rows),
        pd.DataFrame(interval_rows),
        pd.DataFrame(alert_rows),
        pd.DataFrame(ablation_rows),
        prediction_frame.reset_index(),
        artifacts,
    )


def bootstrap_differences(
    prediction_frames: dict[int, pd.DataFrame],
    model_a: str = "sae",
    model_b: str = "persistence",
    iterations: int = 2000,
    seed: int = 20261228,
) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rows = []
    for horizon, frame in prediction_frames.items():
        frame = frame.copy()
        frame["date"] = pd.to_datetime(frame["origin"]).dt.normalize()
        daily = frame.assign(abs_a=np.abs(frame["actual"] - frame[model_a]), abs_b=np.abs(frame["actual"] - frame[model_b])).groupby("date")[["abs_a", "abs_b"]].mean()
        differences = (daily["abs_a"] - daily["abs_b"]).to_numpy() * 100.0
        samples = rng.choice(differences, size=(iterations, len(differences)), replace=True).mean(axis=1)
        rows.append(
            {
                "horizon": horizon,
                "model_a": model_a,
                "model_b": model_b,
                "mean_difference_pp": float(differences.mean()),
                "ci95_low_pp": float(np.quantile(samples, 0.025)),
                "ci95_high_pp": float(np.quantile(samples, 0.975)),
                "days": int(len(differences)),
            }
        )
    return pd.DataFrame(rows)


def build_evaluation_slices(
    prediction_frames: dict[int, pd.DataFrame],
    mase_scale: float,
) -> pd.DataFrame:
    rows = []
    all_model_names = (
        "persistence",
        "seasonal_yesterday",
        "seasonal_lastweek",
        "damped_momentum",
        "ridge",
        "sae",
        "sae_alert",
    )
    for horizon, frame in prediction_frames.items():
        model_names = tuple(model for model in all_model_names if model in frame.columns)
        origin = pd.to_datetime(frame["origin"])
        hour = origin.dt.hour
        slice_masks = {
            "time_of_day": {
                "night_00_06": hour < 6,
                "morning_06_12": (hour >= 6) & (hour < 12),
                "afternoon_12_18": (hour >= 12) & (hour < 18),
                "evening_18_24": hour >= 18,
            },
            "week_type": {
                "weekday": origin.dt.day_of_week < 5,
                "weekend": origin.dt.day_of_week >= 5,
            },
            "occupancy_regime": {
                "low_below_60": frame["origin_occupancy"] < 0.60,
                "medium_60_85": (frame["origin_occupancy"] >= 0.60) & (frame["origin_occupancy"] < 0.85),
                "high_85_plus": frame["origin_occupancy"] >= 0.85,
            },
        }
        for model in model_names:
            for slice_type, values in slice_masks.items():
                for slice_value, mask in values.items():
                    subset = frame.loc[mask]
                    if len(subset) < 10:
                        continue
                    rows.append(
                        {
                            "horizon": horizon,
                            "model": model,
                            "slice_type": slice_type,
                            "slice_value": slice_value,
                            **regression_metrics(
                                subset["actual"].to_numpy(dtype=float),
                                subset[model].to_numpy(dtype=float),
                                mase_scale,
                            ),
                        }
                    )
    return pd.DataFrame(rows)


def rolling_origin_validation(
    occ: pd.Series,
    horizons: tuple[int, ...] = (1, 4, 8, 12),
) -> pd.DataFrame:
    folds = (
        SplitConfig("2016-10-31", "2016-11-30", "2016-12-31"),
        SplitConfig("2016-11-30", "2016-12-31", "2017-01-31"),
        SplitConfig("2016-12-31", "2017-01-31", "2017-02-28"),
    )
    rows = []
    for fold_index, split in enumerate(folds, start=1):
        for horizon in horizons:
            data = build_dataset(occ, horizon, split)
            train = data[data["split"].eq("train")]
            validation = data[data["split"].eq("validation")]
            test = data[data["split"].eq("test")]
            if train.empty or validation.empty or test.empty:
                continue

            y_valid = validation["target"].to_numpy(dtype=float)
            y_test = test["target"].to_numpy(dtype=float)
            fold_mase_scale = float(np.mean(np.abs(np.diff(train["occ_t"].to_numpy(dtype=float)))))
            val_baselines = baseline_validation(validation)
            test_baselines = baseline_forecasts(test)
            predictions = {
                "persistence": test_baselines["persistence"],
                "seasonal_yesterday": test_baselines["seasonal_yesterday"],
                "seasonal_lastweek": test_baselines["seasonal_lastweek"],
            }
            momentum = momentum_forecast(train, validation, test, horizon)
            ridge = fit_ridge(train, validation, test, FEATURE_GROUPS["full"])
            ensemble = ensemble_forecast(ridge, momentum, y_valid)
            predictions.update(
                {
                    "damped_momentum": momentum.test,
                    "ridge": ridge.test,
                    "sae": ensemble.test,
                }
            )
            for model, pred in predictions.items():
                rows.append(
                    {
                        "fold": fold_index,
                        "train_end": split.train_end,
                        "validation_end": split.valid_end,
                        "test_end": split.test_end,
                        "horizon": horizon,
                        "model": model,
                        **regression_metrics(y_test, pred, fold_mase_scale),
                    }
                )
    return pd.DataFrame(rows)


def run_experiments(
    occ: pd.Series,
    split: SplitConfig,
    horizons: tuple[int, ...] = (1, 4, 8, 12),
) -> dict[str, object]:
    train_occ = occ[occ.index <= pd.Timestamp(split.train_end) + pd.Timedelta(days=1) - pd.Timedelta(minutes=1)]
    mase_scale = float(np.mean(np.abs(np.diff(train_occ.dropna().to_numpy()))))

    metrics = []
    intervals = []
    alerts = []
    ablations = []
    artifacts = {}
    prediction_frames = {}
    for horizon in horizons:
        metric_df, interval_df, alert_df, ablation_df, prediction_df, horizon_artifacts = evaluate_horizon(occ, horizon, split, mase_scale)
        metrics.append(metric_df)
        intervals.append(interval_df)
        alerts.append(alert_df)
        ablations.append(ablation_df)
        prediction_frames[horizon] = prediction_df
        artifacts[str(horizon)] = horizon_artifacts

    metrics_df = pd.concat(metrics, ignore_index=True)
    intervals_df = pd.concat(intervals, ignore_index=True)
    alerts_df = pd.concat(alerts, ignore_index=True)
    ablations_df = pd.concat(ablations, ignore_index=True)
    bootstrap_df = bootstrap_differences(prediction_frames)
    slices_df = build_evaluation_slices(prediction_frames, mase_scale)
    rolling_df = rolling_origin_validation(occ, horizons)

    return {
        "metrics": metrics_df,
        "intervals": intervals_df,
        "alerts": alerts_df,
        "ablations": ablations_df,
        "bootstrap": bootstrap_df,
        "evaluation_slices": slices_df,
        "rolling_validation": rolling_df,
        "predictions": prediction_frames,
        "artifacts": artifacts,
        "mase_scale": mase_scale,
    }


def save_results(results: dict[str, object], output_dir: str | Path) -> None:
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    for name in ("metrics", "intervals", "alerts", "ablations", "bootstrap", "evaluation_slices", "rolling_validation"):
        frame = results[name]
        frame.to_csv(out / f"{name}.csv", index=False)
    for horizon, frame in results["predictions"].items():
        frame.to_csv(out / f"predictions_h{horizon}.csv", index=False)

    summary = {
        "mase_scale": results["mase_scale"],
        "horizons": sorted(results["predictions"].keys()),
        "metric_rows": int(len(results["metrics"])),
        "evaluation_slice_rows": int(len(results["evaluation_slices"])),
        "rolling_validation_rows": int(len(results["rolling_validation"])),
        "test_rows_by_horizon": {str(h): int(len(frame)) for h, frame in results["predictions"].items()},
    }
    with (out / "experiment_summary.json").open("w", encoding="utf-8") as handle:
        json.dump(summary, handle, indent=2)

    with pd.ExcelWriter(out / "results.xlsx", engine="openpyxl") as writer:
        for name in ("metrics", "intervals", "alerts", "ablations", "bootstrap", "evaluation_slices", "rolling_validation"):
            results[name].to_excel(writer, sheet_name=name[:31], index=False)
