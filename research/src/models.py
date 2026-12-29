from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Iterable

import numpy as np
import pandas as pd

CALENDAR_FEATURES = (
    [f"slot_{kind}_{order}" for order in range(1, 5) for kind in ("sin", "cos")]
    + [f"dow_{day}" for day in range(7)]
    + ["weekend", "year_sin", "year_cos", "trend"]
)
LAG_FEATURES = [
    "occ_t",
    "occ_t_1",
    "occ_t_3",
    "occ_t_15",
    "occ_t_95",
    "occ_t_671",
    "yesterday_same_slot",
    "lastweek_same_slot",
]
ROLLING_FEATURES = [
    "roll_mean_4",
    "roll_std_4",
    "roll_mean_16",
    "roll_std_16",
    "roll_mean_96",
    "roll_std_96",
]
FEATURE_GROUPS = {
    "calendar": CALENDAR_FEATURES,
    "calendar_lag": CALENDAR_FEATURES + LAG_FEATURES,
    "full": CALENDAR_FEATURES + LAG_FEATURES + ROLLING_FEATURES,
}
ALPHAS = (0.01, 0.1, 1.0, 10.0, 100.0, 1000.0)
LEVELS = (0.80, 0.90, 0.95)


@dataclass
class ForecastResult:
    name: str
    validation: np.ndarray
    test: np.ndarray
    metadata: dict
    artifact: dict | None = None


class RidgeRegressor:
    def __init__(self, alpha: float):
        self.alpha = float(alpha)
        self.mean_: np.ndarray | None = None
        self.scale_: np.ndarray | None = None
        self.coef_: np.ndarray | None = None
        self.intercept_: float = 0.0

    def fit(self, x: np.ndarray, y: np.ndarray) -> "RidgeRegressor":
        self.mean_ = x.mean(axis=0)
        self.scale_ = x.std(axis=0)
        self.scale_[self.scale_ < 1e-12] = 1.0
        z = (x - self.mean_) / self.scale_
        design = np.column_stack([np.ones(len(z)), z])
        penalty = np.eye(design.shape[1]) * self.alpha
        penalty[0, 0] = 0.0
        rhs = design.T @ y
        theta = np.linalg.solve(design.T @ design + penalty, rhs)
        self.intercept_ = float(theta[0])
        self.coef_ = theta[1:]
        return self

    def predict(self, x: np.ndarray) -> np.ndarray:
        z = (x - self.mean_) / self.scale_
        return self.intercept_ + z @ self.coef_

    def to_dict(self, features: list[str], alpha: float) -> dict:
        return {
            "kind": "ridge",
            "alpha": float(alpha),
            "features": features,
            "intercept": float(self.intercept_),
            "mean": self.mean_.tolist(),
            "scale": self.scale_.tolist(),
            "coef": self.coef_.tolist(),
        }


def _clip(values: np.ndarray) -> np.ndarray:
    return np.clip(values, 0.0, 1.0)


def _rmse(y: np.ndarray, pred: np.ndarray) -> float:
    return float(np.sqrt(np.mean((y - pred) ** 2)))


def fit_ridge(
    train: pd.DataFrame,
    validation: pd.DataFrame,
    test: pd.DataFrame,
    features: Iterable[str],
    alphas: Iterable[float] = ALPHAS,
) -> ForecastResult:
    features = list(features)
    x_train = train[features].to_numpy(dtype=float)
    y_train = train["target"].to_numpy(dtype=float)
    x_valid = validation[features].to_numpy(dtype=float)
    y_valid = validation["target"].to_numpy(dtype=float)
    x_test = test[features].to_numpy(dtype=float)

    best_alpha = None
    best_score = math.inf
    best_valid = None
    for alpha in alphas:
        model = RidgeRegressor(alpha).fit(x_train, y_train)
        pred = _clip(model.predict(x_valid))
        score = _rmse(y_valid, pred)
        if score < best_score:
            best_score = score
            best_alpha = float(alpha)
            best_valid = pred

    model = RidgeRegressor(best_alpha).fit(x_train, y_train)
    test_pred = _clip(model.predict(x_test))
    return ForecastResult(
        name="ridge",
        validation=best_valid,
        test=test_pred,
        metadata={"alpha": best_alpha, "validation_rmse": best_score, "n_features": len(features)},
        artifact=model.to_dict(features, best_alpha),
    )


def momentum_forecast(
    train: pd.DataFrame,
    validation: pd.DataFrame,
    test: pd.DataFrame,
    horizon: int,
) -> ForecastResult:
    betas = np.linspace(0.0, 1.0, 21)
    y_valid = validation["target"].to_numpy(dtype=float)
    best_beta = 0.0
    best_score = math.inf
    best_valid = None
    for beta in betas:
        pred = _clip(
            validation["occ_t"].to_numpy(dtype=float)
            + beta
            * (validation["occ_t"] - validation["occ_t_3"]).to_numpy(dtype=float)
            / 3.0
            * horizon
        )
        score = _rmse(y_valid, pred)
        if score < best_score:
            best_score = score
            best_beta = float(beta)
            best_valid = pred

    test_pred = _clip(
        test["occ_t"].to_numpy(dtype=float)
        + best_beta
        * (test["occ_t"] - test["occ_t_3"]).to_numpy(dtype=float)
        / 3.0
        * horizon
    )
    return ForecastResult(
        name="damped_momentum",
        validation=best_valid,
        test=test_pred,
        metadata={"beta": best_beta, "validation_rmse": best_score},
        artifact={"kind": "damped_momentum", "beta": float(best_beta)},
    )


def baseline_forecasts(test: pd.DataFrame) -> dict[str, np.ndarray]:
    return {
        "persistence": _clip(test["occ_t"].to_numpy(dtype=float)),
        "seasonal_yesterday": _clip(test["yesterday_same_slot"].to_numpy(dtype=float)),
        "seasonal_lastweek": _clip(test["lastweek_same_slot"].to_numpy(dtype=float)),
    }


def baseline_validation(validation: pd.DataFrame) -> dict[str, np.ndarray]:
    return {
        "persistence": _clip(validation["occ_t"].to_numpy(dtype=float)),
        "seasonal_yesterday": _clip(validation["yesterday_same_slot"].to_numpy(dtype=float)),
        "seasonal_lastweek": _clip(validation["lastweek_same_slot"].to_numpy(dtype=float)),
    }


def ensemble_forecast(
    ridge: ForecastResult,
    momentum: ForecastResult,
    y_valid: np.ndarray,
) -> ForecastResult:
    weights = np.linspace(0.0, 1.0, 21)
    best_weight = 0.0
    best_score = math.inf
    best_valid = None
    for weight in weights:
        pred = _clip(weight * ridge.validation + (1.0 - weight) * momentum.validation)
        score = _rmse(y_valid, pred)
        if score < best_score:
            best_score = score
            best_weight = float(weight)
            best_valid = pred
    test_pred = _clip(best_weight * ridge.test + (1.0 - best_weight) * momentum.test)
    return ForecastResult(
        name="sae",
        validation=best_valid,
        test=test_pred,
        metadata={"ridge_weight": best_weight, "validation_rmse": best_score},
        artifact={"kind": "sae", "ridge_weight": float(best_weight)},
    )


def _conformal_quantile(values: np.ndarray, q: float) -> float:
    ordered = np.sort(np.asarray(values, dtype=float))
    if len(ordered) == 0:
        return 0.0
    rank = math.ceil((len(ordered) + 1) * q)
    index = min(max(rank - 1, 0), len(ordered) - 1)
    return float(ordered[index])


def fit_conformal_calibrator(
    y_valid: np.ndarray,
    pred_valid: np.ndarray,
    origin_valid: np.ndarray,
    scale_valid: np.ndarray,
    levels: Iterable[float] = LEVELS,
) -> dict:
    scale_valid = np.maximum(np.asarray(scale_valid, dtype=float), 0.005)
    residual = (y_valid - pred_valid) / scale_valid
    bins_valid = np.digitize(origin_valid, [0.60, 0.85])
    output: dict[str, dict] = {}

    for level in levels:
        alpha = 1.0 - level
        global_lower = _conformal_quantile(residual, alpha / 2.0)
        global_upper = _conformal_quantile(residual, 1.0 - alpha / 2.0)
        regimes = []
        counts = []
        for bin_id in (0, 1, 2):
            mask_valid = bins_valid == bin_id
            count = int(mask_valid.sum())
            counts.append(count)
            if count < 50:
                regimes.append([global_lower, global_upper])
            else:
                local = residual[mask_valid]
                regimes.append([
                    _conformal_quantile(local, alpha / 2.0),
                    _conformal_quantile(local, 1.0 - alpha / 2.0),
                ])
        output[str(float(level))] = {
            "global": [global_lower, global_upper],
            "regimes": regimes,
            "counts": counts,
        }

    return {
        "scaleFloor": 0.005,
        "regimeEdges": [0.60, 0.85],
        "minRegimeSamples": 50,
        "levels": output,
    }


def apply_conformal_calibrator(
    calibrator: dict,
    pred_eval: np.ndarray,
    origin_eval: np.ndarray,
    scale_eval: np.ndarray,
    level: float,
) -> dict[str, np.ndarray]:
    scale_eval = np.maximum(np.asarray(scale_eval, dtype=float), calibrator["scaleFloor"])
    bins_eval = np.digitize(origin_eval, calibrator["regimeEdges"])
    level_data = calibrator["levels"][str(float(level))]
    global_lower, global_upper = level_data["global"]
    lower = np.full(len(pred_eval), global_lower, dtype=float)
    upper = np.full(len(pred_eval), global_upper, dtype=float)

    for bin_id in (0, 1, 2):
        if level_data["counts"][bin_id] < calibrator["minRegimeSamples"]:
            continue
        mask_eval = bins_eval == bin_id
        lower[mask_eval], upper[mask_eval] = level_data["regimes"][bin_id]

    return {
        "lower": _clip(pred_eval + lower * scale_eval),
        "upper": _clip(pred_eval + upper * scale_eval),
        "point": pred_eval,
    }


def conformal_bounds(
    y_valid: np.ndarray,
    pred_valid: np.ndarray,
    y_eval: np.ndarray,
    pred_eval: np.ndarray,
    origin_valid: np.ndarray,
    origin_eval: np.ndarray,
    levels: Iterable[float] = LEVELS,
    scale_valid: np.ndarray | None = None,
    scale_eval: np.ndarray | None = None,
) -> dict[float, dict[str, np.ndarray]]:
    if scale_valid is None:
        scale_valid = np.ones(len(y_valid), dtype=float)
    if scale_eval is None:
        scale_eval = np.ones(len(y_eval), dtype=float)
    calibrator = fit_conformal_calibrator(
        y_valid,
        pred_valid,
        origin_valid,
        scale_valid,
        levels,
    )
    return {
        float(level): apply_conformal_calibrator(
            calibrator,
            pred_eval,
            origin_eval,
            scale_eval,
            float(level),
        )
        for level in levels
    }
