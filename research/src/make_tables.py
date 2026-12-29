from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd


def _metric(metrics: pd.DataFrame, horizon: int, model: str, column: str) -> float:
    return float(metrics[(metrics["horizon"].eq(horizon)) & (metrics["model"].eq(model))][column].iloc[0])


def _write(path: Path, content: str) -> None:
    path.write_text(content.strip() + "\n", encoding="utf-8")


def make_tables(output: Path) -> None:
    quality = json.loads((output / "data_quality.json").read_text())
    metrics = pd.read_csv(output / "metrics.csv")
    ablations = pd.read_csv(output / "ablations.csv")
    intervals = pd.read_csv(output / "intervals.csv")
    alerts = pd.read_csv(output / "alerts.csv")
    bootstrap = pd.read_csv(output / "bootstrap.csv")

    data_rows = [
        ("Raw records", f"{quality['rows_total']:,}"),
        ("Numeric availability records", f"{quality['rows_numeric']:,}"),
        ("OPEN / FULL state records", f"{quality['rows_open']:,} / {quality['rows_full']:,}"),
        ("Observed days", str(quality["days_observed"])),
        ("Missing 15-minute slots", f"{quality['daily_grid_missing']:,} ({quality['daily_grid_missing_rate']*100:.2f}\\%)"),
        ("Interpolated short gaps", f"{quality['interpolated_slots']:,}"),
        ("Quarantined points", f"{quality['quarantined_points']:,}"),
        ("Nominal capacity", f"{int(quality['capacity']):,}"),
    ]
    body = "\n".join(f"{item} & {value} \\\\" for item, value in data_rows)
    _write(output / "tab_data_quality.tex", "\\begin{tabular}{lr}\n\\toprule\nItem & Value \\\\\n\\midrule\n" + body + "\n\\bottomrule\n\\end{tabular}")

    metric_rows = []
    for horizon in (1, 4, 8, 12):
        persistence = _metric(metrics, horizon, "persistence", "mae_pp")
        momentum = _metric(metrics, horizon, "damped_momentum", "mae_pp")
        ridge = _metric(metrics, horizon, "ridge", "mae_pp")
        sae = _metric(metrics, horizon, "sae", "mae_pp")
        rmse = _metric(metrics, horizon, "sae", "rmse_pp")
        improvement = 100 * (1 - sae / persistence)
        metric_rows.append(f"{horizon*15} & {persistence:.3f} & {momentum:.3f} & {ridge:.3f} & \\textbf{{{sae:.3f}}} & {rmse:.3f} & {improvement:.1f}\\% \\\\")
    _write(
        output / "tab_metrics.tex",
        "\\begin{tabular}{lrrrrrr}\n\\toprule\nHorizon & Persist. & Momentum & Ridge & SAE & SAE & MAE gain \\\\\n(min) & MAE & MAE & MAE & MAE & RMSE & vs. persist. \\\\\n\\midrule\n"
        + "\n".join(metric_rows)
        + "\n\\bottomrule\n\\end{tabular}",
    )

    group_labels = [("calendar", "Calendar"), ("calendar_lag", "+ Lag"), ("full", "+ Rolling"), ("sae_ensemble", "SAE")]
    ablation_rows = []
    for group, label in group_labels:
        frame = ablations[ablations["feature_group"].eq(group)].set_index("horizon")
        values = " & ".join(f"{frame.loc[h, 'mae_pp']:.3f}" for h in (1, 4, 8, 12))
        ablation_rows.append(f"{label} & {values} \\\\")
    _write(
        output / "tab_ablation.tex",
        "\\begin{tabular}{lrrrr}\n\\toprule\nFeature group & 15 min & 60 min & 120 min & 180 min \\\\\n\\midrule\n"
        + "\n".join(ablation_rows)
        + "\n\\bottomrule\n\\end{tabular}",
    )

    interval_rows = []
    sae_intervals = intervals[intervals["model"].eq("sae")]
    for horizon in (1, 4, 8, 12):
        frame = sae_intervals[sae_intervals["horizon"].eq(horizon)].set_index("nominal_level")
        interval_rows.append(
            f"{horizon*15} & {frame.loc[0.8, 'empirical_coverage']*100:.1f}\\% & {frame.loc[0.9, 'empirical_coverage']*100:.1f}\\% & {frame.loc[0.95, 'empirical_coverage']*100:.1f}\\% & {frame.loc[0.9, 'average_width_pp']:.2f} \\\\"
        )
    _write(
        output / "tab_intervals.tex",
        "\\begin{tabular}{lrrrr}\n\\toprule\nHorizon & Cov. 80\\% & Cov. 90\\% & Cov. 95\\% & 90\\% width \\\\\n(min) & nominal & nominal & nominal & (pp) \\\\\n\\midrule\n"
        + "\n".join(interval_rows)
        + "\n\\bottomrule\n\\end{tabular}",
    )

    alert_models = [("persistence", "Persistence"), ("damped_momentum", "Momentum"), ("ridge", "Ridge"), ("sae_alert", "SAE-Alert")]
    alert_rows = []
    for model, label in alert_models:
        f1_values = " & ".join(f"{_metric(alerts, h, model, 'f1'):.3f}" for h in (1, 4, 8, 12))
        precision = _metric(alerts, 12, model, "precision")
        recall = _metric(alerts, 12, model, "recall")
        false_alarms = _metric(alerts, 12, model, "false_alarms_per_day")
        alert_rows.append(f"{label} & {f1_values} & {precision:.3f} & {recall:.3f} & {false_alarms:.2f} \\\\")
    _write(
        output / "tab_alerts.tex",
        "\\begin{tabular}{lrrrrrrr}\n\\toprule\nModel & F1 & F1 & F1 & F1 & Prec. & Rec. & False \\\\\n & 15m & 60m & 120m & 180m & 180m & 180m & alarms/day \\\\\n\\midrule\n"
        + "\n".join(alert_rows)
        + "\n\\bottomrule\n\\end{tabular}",
    )

    bootstrap_rows = []
    for _, row in bootstrap.iterrows():
        bootstrap_rows.append(f"{int(row['horizon'])*15} & {row['mean_difference_pp']:.3f} & [{row['ci95_low_pp']:.3f}, {row['ci95_high_pp']:.3f}] \\\\")
    _write(
        output / "tab_bootstrap.tex",
        "\\begin{tabular}{lrr}\n\\toprule\nHorizon (min) & Mean $\\Delta$MAE (pp) & 95\\% block-bootstrap CI \\\\\n\\midrule\n"
        + "\n".join(bootstrap_rows)
        + "\n\\bottomrule\n\\end{tabular}",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate LaTeX table fragments from experiment outputs.")
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    make_tables(Path(args.output))


if __name__ == "__main__":
    main()
