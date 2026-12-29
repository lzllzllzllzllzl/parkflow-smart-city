# SAE-CRB Parking Occupancy Study

This directory contains the reproducible experiment pipeline and English SCI-style manuscript for the KLCC parking occupancy study. The original frontend, PDF, PPTX, and workbook in the parent directory are not modified.

## Structure

- `data/raw/parking-klcc-2016-2017.xlsx`: read-only copy of the supplied workbook.
- `src/preprocess.py`: timestamp normalization, mixed-state handling, anomaly quarantine, short-gap interpolation, and feature construction.
- `src/models.py`: persistence/seasonal baselines, damped momentum, ridge regression, SAE, SAE-Alert, and locally scaled conformal bounds.
- `src/evaluate.py`: direct multi-horizon evaluation, ablation, interval calibration, alert evaluation, and day-block bootstrap.
- `src/run_experiments.py`: one-command experiment entry point.
- `src/make_figures.py`: vector figures and numeric LaTeX macros.
- `src/make_tables.py`: LaTeX table fragments generated from CSV outputs.
- `outputs/`: metrics, predictions, figures, tables, macros, and `results.xlsx`.
- `paper/main.tex`, `paper/refs.bib`: manuscript source.
- `paper/paper.pdf`: compiled manuscript.

## Data provenance

SHA-256 of the raw workbook:

```text
95930ede498726f1eab88d8b86ff005a7b6f0118310574a324180c58dde2bb37
```

## Reproduce

Run with isolated Python mode so the data directory cannot shadow standard-library modules:

```bash
zcode-python -I research/src/run_experiments.py \
  --data research/data/raw/parking-klcc-2016-2017.xlsx \
  --output research/outputs

zcode-python -I research/src/make_figures.py \
  --data research/data/raw/parking-klcc-2016-2017.xlsx \
  --output research/outputs

zcode-python -I research/src/make_tables.py \
  --output research/outputs
```

## Neon / Postgres data infrastructure

The core pipeline is tracked in Git; raw data, generated outputs, presentations, and paper artifacts remain ignored.

```bash
npm run db:migrate
node --env-file=.env.local --input-type=module -e "import { spawnSync } from 'node:child_process'; const r = spawnSync('zcode-python', ['-I', 'research/src/etl_postgres.py', '--data', 'research/data/raw/parking-klcc-2016-2017.xlsx', '--web-dir', 'public/data'], { stdio: 'inherit', env: process.env }); process.exit(r.status ?? 1);"
npm run dev:api
```

The ETL writes:

- `occupancy_observation`: P-01 historical observations plus explicitly simulated P-02/P-03 observations.
- `data_quality_report`: raw data quality metrics.
- `model_artifact` and `evaluation_report`: browser model and evaluation documents.
- `etl_run`: source hash, status, row counts, and timestamps.

The API exposes `/api/health`, `/api/lots`, `/api/parkflow/bootstrap`, `/api/parkflow/state`, `/api/parkflow/dates`, `/api/parkflow/quality`, and `/api/parkflow/etl-runs`.

## Compile the paper

The PDF skill wrapper is preferred:

```bash
cd research/paper
PATH="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/native/tectonic:$PATH" \
  zcode-python -I /Users/bytedance/.zcode/cli/plugins/cache/zcode-plugins-official/pdf/0.2.11/skills/pdf/scripts/pdf.py \
  convert.latex main.tex --runs 3 --keep-logs

mv main.pdf paper.pdf
```

If the wrapper's two-minute limit is reached while Tectonic downloads packages on a cold cache, allow the initial download to finish once, then rerun the wrapper.

## Evaluation protocol

- Training: 2016-06-02 to 2017-03-31.
- Validation: 2017-04-01 to 2017-05-31.
- Testing: 2017-06-01 to 2017-08-09.
- Horizons: 15, 60, 120, and 180 minutes.
- Split assignment uses target time, not origin time, preventing horizon labels from crossing split boundaries.
- Validation is divided chronologically into 60% tuning and 40% Conformal calibration.
- Short gaps use causal forward interpolation; leading gaps remain missing.
- No random shuffling; all model and threshold selection uses tuning data only.
- Metrics: MAE, RMSE, WAPE, sMAPE, MASE, R², peak-hour MAE, interval coverage/width, alert precision/recall/F1, false alarms per day, paired day-block bootstrap confidence intervals, time/weekend/occupancy-regime slices, and three rolling-origin folds.

## Academic presentation

The 15-slide Chinese report deck is generated with:

```bash
zcode-python -I research/presentation/build_deck.py
```

Outputs:

- `research/presentation/SAE_CRB_Academic_Report.pptx`
- `research/presentation/SAE_CRB_Academic_Report.pdf`

The deck uses the restored journal-style figures and includes speaker notes on every slide.
