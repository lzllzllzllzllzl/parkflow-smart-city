from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import matplotlib as mpl
import numpy as np
import pandas as pd

mpl.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import LinearSegmentedColormap

sys.path.insert(0, str(Path(__file__).resolve().parent))
from preprocess import CAPACITY, clean_occupancy, load_raw

COLORS = {
    "persistence": "#6B7280",
    "seasonal_yesterday": "#9CA3AF",
    "seasonal_lastweek": "#C4C9CE",
    "damped_momentum": "#D97706",
    "ridge": "#2F6FED",
    "sae": "#0F766E",
    "sae_alert": "#7C3AED",
}
LABELS = {
    "persistence": "Persistence",
    "seasonal_yesterday": "Yesterday",
    "seasonal_lastweek": "Last week",
    "damped_momentum": "Damped momentum",
    "ridge": "Ridge",
    "sae": "SAE",
    "sae_alert": "SAE-Alert",
}


def _style() -> None:
    plt.rcParams.update(
        {
            "font.family": "serif",
            "font.serif": ["Times New Roman", "DejaVu Serif"],
            "font.size": 8,
            "axes.labelsize": 8,
            "axes.titlesize": 9,
            "legend.fontsize": 7,
            "xtick.labelsize": 7,
            "ytick.labelsize": 7,
            "axes.linewidth": 0.6,
            "grid.linewidth": 0.4,
            "grid.alpha": 0.35,
            "pdf.fonttype": 42,
            "ps.fonttype": 42,
        }
    )


def _save(fig, output: Path, stem: str) -> None:
    fig.savefig(output / f"{stem}.pdf", bbox_inches="tight")
    fig.savefig(output / f"{stem}.png", dpi=220, bbox_inches="tight")
    plt.close(fig)


def figure_data_overview(occ: pd.Series, output: Path) -> None:
    daily = occ.resample("D").mean()
    heat = occ.groupby([occ.index.day_of_week, occ.index.hour]).mean().unstack(0)
    heat = heat.reindex(index=np.arange(24), columns=np.arange(7))

    fig, axes = plt.subplots(1, 2, figsize=(7.2, 2.6), constrained_layout=True, gridspec_kw={"width_ratios": [1.25, 1]})
    axes[0].plot(daily.index, daily.to_numpy() * 100, color="#0F766E", linewidth=0.8)
    axes[0].axhline(90, color="#B91C1C", linestyle="--", linewidth=0.6)
    axes[0].set_ylabel("Daily mean occupancy (%)")
    axes[0].set_xlabel("Date")
    axes[0].grid(True, axis="y")
    axes[0].tick_params(axis="x", rotation=30)

    cmap = LinearSegmentedColormap.from_list("parking", ["#F8FAFC", "#99F6E4", "#0F766E", "#134E4A"])
    image = axes[1].imshow(heat.to_numpy() * 100, aspect="auto", origin="lower", cmap=cmap, vmin=0, vmax=100)
    axes[1].set_yticks([0, 6, 12, 18, 23])
    axes[1].set_yticklabels(["00", "06", "12", "18", "23"])
    axes[1].set_xticks(range(7))
    axes[1].set_xticklabels(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])
    axes[1].set_xlabel("Day of week")
    axes[1].set_ylabel("Hour of day")
    colorbar = fig.colorbar(image, ax=axes[1], fraction=0.046, pad=0.03)
    colorbar.set_label("Occupancy (%)")
    _save(fig, output, "fig1_data_overview")


def figure_multihorizon(metrics: pd.DataFrame, output: Path) -> None:
    selected = ["persistence", "damped_momentum", "ridge", "sae"]
    fig, axes = plt.subplots(1, 2, figsize=(7.2, 2.6), constrained_layout=True)
    for model in selected:
        frame = metrics[metrics["model"].eq(model)].sort_values("horizon")
        axes[0].plot(frame["horizon"] * 15, frame["mae_pp"], marker="o", markersize=3, color=COLORS[model], label=LABELS[model])
        axes[1].plot(frame["horizon"] * 15, frame["rmse_pp"], marker="o", markersize=3, color=COLORS[model], label=LABELS[model])
    for axis, title, ylabel in ((axes[0], "(a) Mean absolute error", "MAE (percentage points)"), (axes[1], "(b) Root mean squared error", "RMSE (percentage points)")):
        axis.set_title(title)
        axis.set_xlabel("Forecast horizon (minutes)")
        axis.set_ylabel(ylabel)
        axis.set_xticks([15, 60, 120, 180])
        axis.grid(True)
    axes[0].legend(frameon=False, ncol=2, loc="upper left")
    _save(fig, output, "fig2_multihorizon")


def figure_ablation(ablations: pd.DataFrame, output: Path) -> None:
    groups = ["calendar", "calendar_lag", "full", "sae_ensemble"]
    labels = ["Calendar", "+ Lag", "+ Rolling", "SAE"]
    x = np.arange(len(groups))
    width = 0.18
    fig, axis = plt.subplots(figsize=(7.2, 2.5), constrained_layout=True)
    for index, horizon in enumerate((1, 4, 8, 12)):
        frame = ablations[ablations["horizon"].eq(horizon)].set_index("feature_group")
        values = [frame.loc[group, "mae_pp"] for group in groups]
        axis.bar(x + (index - 1.5) * width, values, width=width, label=f"{horizon * 15} min", color=["#99F6E4", "#5EEAD4", "#14B8A6", "#0F766E"][index])
    axis.set_xticks(x)
    axis.set_xticklabels(labels)
    axis.set_ylabel("MAE (percentage points)")
    axis.set_yscale("log")
    axis.grid(True, axis="y")
    axis.legend(frameon=False, ncol=4, loc="upper right")
    _save(fig, output, "fig3_ablation")


def figure_intervals(intervals: pd.DataFrame, output: Path) -> None:
    fig, axes = plt.subplots(1, 2, figsize=(7.2, 2.6), constrained_layout=True)
    sae = intervals[intervals["model"].eq("sae")]
    for horizon in (1, 4, 8, 12):
        frame = sae[sae["horizon"].eq(horizon)].sort_values("nominal_level")
        axes[0].plot(frame["nominal_level"] * 100, frame["empirical_coverage"] * 100, marker="o", markersize=3, label=f"{horizon * 15} min")
    axes[0].plot([80, 95], [80, 95], linestyle="--", color="#111827", linewidth=0.6, label="Ideal")
    axes[0].set_xlabel("Nominal coverage (%)")
    axes[0].set_ylabel("Empirical coverage (%)")
    axes[0].set_xlim(78, 97)
    axes[0].set_ylim(70, 100)
    axes[0].grid(True)
    axes[0].legend(frameon=False, ncol=3, loc="lower right")

    wide = intervals[intervals["nominal_level"].eq(0.90)]
    for model in ("persistence", "damped_momentum", "ridge", "sae"):
        frame = wide[wide["model"].eq(model)].sort_values("horizon")
        axes[1].plot(frame["horizon"] * 15, frame["average_width_pp"], marker="o", markersize=3, color=COLORS[model], label=LABELS[model])
    axes[1].set_xlabel("Forecast horizon (minutes)")
    axes[1].set_ylabel("90% interval width (pp)")
    axes[1].set_xticks([15, 60, 120, 180])
    axes[1].grid(True)
    axes[1].legend(frameon=False, ncol=2, loc="upper left")
    _save(fig, output, "fig4_intervals")


def figure_alerts(alerts: pd.DataFrame, output: Path) -> None:
    fig, axes = plt.subplots(1, 2, figsize=(7.2, 2.6), constrained_layout=True)
    for model in ("persistence", "damped_momentum", "ridge", "sae_alert"):
        frame = alerts[alerts["model"].eq(model)].sort_values("horizon")
        axes[0].plot(frame["horizon"] * 15, frame["f1"], marker="o", markersize=3, color=COLORS[model], label=LABELS[model])
    axes[0].set_xlabel("Forecast horizon (minutes)")
    axes[0].set_ylabel("Alert F1")
    axes[0].set_xticks([15, 60, 120, 180])
    axes[0].set_ylim(0.25, 1.0)
    axes[0].grid(True)
    axes[0].legend(frameon=False, ncol=2, loc="lower left")

    frame = alerts[alerts["horizon"].eq(12)]
    for _, row in frame.iterrows():
        if row["model"] not in ("persistence", "damped_momentum", "ridge", "sae_alert"):
            continue
        axes[1].scatter(row["recall"], row["precision"], s=24, color=COLORS[row["model"]], label=LABELS[row["model"]])
        axes[1].annotate(LABELS[row["model"]], (row["recall"], row["precision"]), xytext=(4, 4), textcoords="offset points", fontsize=6)
    axes[1].set_xlabel("Recall")
    axes[1].set_ylabel("Precision")
    axes[1].set_xlim(0.55, 1.02)
    axes[1].set_ylim(0.55, 1.02)
    axes[1].grid(True)
    _save(fig, output, "fig5_alerts")


def figure_case_study(predictions: pd.DataFrame, output: Path) -> pd.Timestamp:
    frame = predictions.copy()
    frame["target_time"] = pd.to_datetime(frame["target_time"])
    frame["date"] = frame["target_time"].dt.normalize()
    daily_max = frame.groupby("date")["actual"].max().sort_values(ascending=False)
    selected_date = daily_max.index[0]
    case = frame[frame["date"].eq(selected_date)].sort_values("target_time")
    fig, axis = plt.subplots(figsize=(7.2, 2.7), constrained_layout=True)
    axis.fill_between(case["target_time"], case["sae_lower90"] * 100, case["sae_upper90"] * 100, color="#2F6FED", alpha=0.15, label="90% risk band")
    axis.plot(case["target_time"], case["actual"] * 100, color="#111827", linewidth=1.0, label="Actual")
    axis.plot(case["target_time"], case["sae"] * 100, color="#0F766E", linewidth=1.0, label="SAE (60 min)")
    axis.axhline(90, color="#B91C1C", linestyle="--", linewidth=0.6, label="Risk threshold")
    axis.set_ylabel("Occupancy (%)")
    axis.set_xlabel("Time")
    axis.grid(True, axis="y")
    axis.legend(frameon=False, ncol=4, loc="lower left")
    _save(fig, output, "fig6_case_study")
    return selected_date


def write_macros(quality: dict, metrics: pd.DataFrame, bootstrap: pd.DataFrame, case_date: pd.Timestamp, output: Path) -> None:
    def metric(horizon: int, model: str, column: str) -> float:
        return float(metrics[(metrics["horizon"].eq(horizon)) & (metrics["model"].eq(model))][column].iloc[0])

    lines = [
        f"\\newcommand{{\\DataRows}}{{{quality['rows_total']:,}}}",
        f"\\newcommand{{\\NumericRows}}{{{quality['rows_numeric']:,}}}",
        f"\\newcommand{{\\StateRows}}{{{quality['rows_open'] + quality['rows_full']:,}}}",
        f"\\newcommand{{\\MissingRate}}{{{quality['daily_grid_missing_rate']*100:.3f}}}",
        f"\\newcommand{{\\Quarantined}}{{{quality['quarantined_points']:,}}}",
        f"\\newcommand{{\\CaseDate}}{{{case_date.strftime('%d %B %Y')}}}",
    ]
    for horizon in (1, 4, 8, 12):
        suffix = {1: "Fifteen", 4: "Sixty", 8: "TwoHour", 12: "ThreeHour"}[horizon]
        lines.extend(
            [
                f"\\newcommand{{\\PersistenceMAE{suffix}}}{{{metric(horizon, 'persistence', 'mae_pp'):.3f}}}",
                f"\\newcommand{{\\SAEMAE{suffix}}}{{{metric(horizon, 'sae', 'mae_pp'):.3f}}}",
                f"\\newcommand{{\\SAERMSE{suffix}}}{{{metric(horizon, 'sae', 'rmse_pp'):.3f}}}",
                f"\\newcommand{{\\SAEImprovement{suffix}}}{{{100*(1-metric(horizon,'sae','mae_pp')/metric(horizon,'persistence','mae_pp')):.1f}}}",
            ]
        )
    (output / "macros.tex").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate paper figures and numeric macros.")
    parser.add_argument("--data", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    _style()
    output = Path(args.output)
    figures = output / "figures"
    figures.mkdir(parents=True, exist_ok=True)

    raw = load_raw(args.data)
    occ, _, quality = clean_occupancy(raw)
    metrics = pd.read_csv(output / "metrics.csv")
    intervals = pd.read_csv(output / "intervals.csv")
    alerts = pd.read_csv(output / "alerts.csv")
    ablations = pd.read_csv(output / "ablations.csv")
    bootstrap = pd.read_csv(output / "bootstrap.csv")
    predictions = pd.read_csv(output / "predictions_h4.csv")

    figure_data_overview(occ, figures)
    figure_multihorizon(metrics, figures)
    figure_ablation(ablations, figures)
    figure_intervals(intervals, figures)
    figure_alerts(alerts, figures)
    case_date = figure_case_study(predictions, figures)
    write_macros(quality, metrics, bootstrap, case_date, output)
    print(json.dumps({"case_date": str(case_date), "figures": sorted(path.name for path in figures.glob('*.pdf'))}, indent=2))


if __name__ == "__main__":
    main()
