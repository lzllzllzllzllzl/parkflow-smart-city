from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import pandas as pd
import psycopg
from psycopg.types.json import Jsonb

sys.path.insert(0, str(Path(__file__).resolve().parent))

from preprocess import CAPACITY, clean_occupancy, load_raw


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(maximum, max(minimum, value))


def _simulated_lots(main_available: int) -> list[tuple[str, int, int, float, list[str]]]:
    north_available = int(round(_clamp(main_available * 0.78 + 520, 0, 4200)))
    south_available = int(round(_clamp(main_available * 0.9 + 260, 0, 3600)))
    return [
        ("P-02", 4200, north_available, ["synthetic", "scenario_adjusted"]),
        ("P-03", 3600, south_available, ["synthetic", "scenario_adjusted"]),
    ]


def import_to_postgres(
    data_path: str | Path,
    web_dir: str | Path,
    database_url: str,
    replace: bool = False,
) -> dict:
    data_path = Path(data_path)
    web_dir = Path(web_dir)
    source_hash = hashlib.sha256(data_path.read_bytes()).hexdigest()

    raw = load_raw(data_path)
    occupancy, _daily, quality = clean_occupancy(raw)

    model_doc = json.loads((web_dir / "sae-crb.json").read_text(encoding="utf-8"))
    evaluation_doc = json.loads((web_dir / "klcc-evaluation.json").read_text(encoding="utf-8"))

    observation_rows: list[tuple] = []
    for index, value in enumerate(occupancy):
        if pd.isna(value):
            continue
        timestamp = occupancy.index[index].to_pydatetime()
        occupied = int(round(float(value) * CAPACITY))
        available = int(CAPACITY - occupied)
        observation_rows.append(
            (
                "P-01",
                timestamp,
                int(CAPACITY),
                occupied,
                available,
                float(value),
                "historical_observed",
                ["historical_replay", "aggregate_only"],
                Jsonb({"slot_index": index, "timestamp_semantics": "naive_local"}),
            )
        )
        for lot_id, capacity, lot_available, flags in _simulated_lots(available):
            lot_occupied = capacity - lot_available
            observation_rows.append(
                (
                    lot_id,
                    timestamp,
                    capacity,
                    lot_occupied,
                    lot_available,
                    lot_occupied / capacity,
                    "simulated",
                    flags,
                    Jsonb({"derived_from": "P-01", "timestamp_semantics": "naive_local"}),
                )
            )

    with psycopg.connect(database_url, autocommit=True) as status_connection:
        with status_connection.cursor() as cursor:
            cursor.execute(
                """
                INSERT INTO etl_run (source_name, source_sha256, status)
                VALUES (%s, %s, 'running')
                RETURNING id
                """,
                (data_path.name, source_hash),
            )
            run_id = cursor.fetchone()[0]

    try:
        with psycopg.connect(database_url) as connection:
            with connection.cursor() as cursor:
                cursor.execute(
                    """
                    CREATE TEMP TABLE occupancy_staging (
                        lot_id text,
                        observed_at timestamp,
                        capacity integer,
                        occupied integer,
                        available integer,
                        occupancy_ratio double precision,
                        source_kind data_source_kind,
                        quality_flags text[],
                        metadata jsonb
                    ) ON COMMIT DROP
                    """
                )
                with cursor.copy(
                    """
                    COPY occupancy_staging (
                        lot_id, observed_at, capacity, occupied, available,
                        occupancy_ratio, source_kind, quality_flags, metadata
                    ) FROM STDIN
                    """
                ) as copy:
                    for row in observation_rows:
                        copy.write_row(row)
                cursor.execute(
                    """
                    CREATE INDEX ON occupancy_staging (lot_id, observed_at, source_kind)
                    """
                )
                cursor.execute(
                    """
                    INSERT INTO occupancy_observation (
                        lot_id, observed_at, capacity, occupied, available,
                        occupancy_ratio, source_kind, quality_flags, metadata
                    )
                    SELECT
                        lot_id, observed_at, capacity, occupied, available,
                        occupancy_ratio, source_kind, quality_flags, metadata
                    FROM occupancy_staging
                    ON CONFLICT (lot_id, observed_at, source_kind) DO UPDATE SET
                        capacity = EXCLUDED.capacity,
                        occupied = EXCLUDED.occupied,
                        available = EXCLUDED.available,
                        occupancy_ratio = EXCLUDED.occupancy_ratio,
                        quality_flags = EXCLUDED.quality_flags,
                        metadata = EXCLUDED.metadata
                    """
                )
                if replace:
                    cursor.execute(
                        """
                        DELETE FROM occupancy_observation AS observation
                        WHERE observation.lot_id IN ('P-01', 'P-02', 'P-03')
                          AND observation.source_kind IN ('historical_observed', 'simulated')
                          AND NOT EXISTS (
                              SELECT 1 FROM occupancy_staging AS staging
                              WHERE staging.lot_id = observation.lot_id
                                AND staging.observed_at = observation.observed_at
                                AND staging.source_kind = observation.source_kind
                          )
                        """
                    )

                cursor.execute(
                    """
                    INSERT INTO data_quality_report (dataset_id, source_kind, report)
                    VALUES (%s, 'historical_observed', %s)
                    """,
                    ("klcc-2016-2017", Jsonb(quality)),
                )

                cursor.execute("UPDATE model_artifact SET active = false WHERE active = true")
                cursor.execute(
                    """
                    INSERT INTO model_artifact (id, document, source_sha256, active)
                    VALUES (%s, %s, %s, true)
                    ON CONFLICT (id) DO UPDATE SET
                        document = EXCLUDED.document,
                        source_sha256 = EXCLUDED.source_sha256,
                        active = true,
                        created_at = now()
                    """,
                    (
                        "sae-crb-v2",
                        Jsonb(model_doc),
                        model_doc.get("source", {}).get("sha256", source_hash),
                    ),
                )

                cursor.execute(
                    """
                    INSERT INTO evaluation_report (id, document)
                    VALUES (%s, %s)
                    ON CONFLICT (id) DO UPDATE SET
                        document = EXCLUDED.document,
                        created_at = now()
                    """,
                    ("klcc-evaluation-v2", Jsonb(evaluation_doc)),
                )

        with psycopg.connect(database_url, autocommit=True) as status_connection:
            with status_connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE etl_run
                    SET status = 'succeeded',
                        completed_at = now(),
                        rows_processed = %s,
                        metadata = %s
                    WHERE id = %s
                    """,
                    (
                        len(observation_rows),
                        Jsonb(
                            {
                                "raw_rows": quality["rows_total"],
                                "numeric_slots": int(occupancy.notna().sum()),
                                "p01_observations": int(occupancy.notna().sum()),
                                "simulated_observations": int(occupancy.notna().sum()) * 2,
                            }
                        ),
                        run_id,
                    ),
                )
    except Exception as error:
        with psycopg.connect(database_url, autocommit=True) as status_connection:
            with status_connection.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE etl_run
                    SET status = 'failed', completed_at = now(), metadata = %s
                    WHERE id = %s
                    """,
                    (Jsonb({"error": str(error)}), run_id),
                )
        raise

    return {
        "etl_run_id": run_id,
        "rows_processed": len(observation_rows),
        "p01_numeric_slots": int(occupancy.notna().sum()),
        "source_sha256": source_hash,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Import KLCC history into ParkFlow Postgres.")
    parser.add_argument("--data", required=True)
    parser.add_argument("--web-dir", default="public/data")
    parser.add_argument("--database-url", default=os.environ.get("DATABASE_URL"))
    parser.add_argument("--replace", action="store_true", help="Replace the full P-01/P-02/P-03 snapshot before import")
    args = parser.parse_args()
    if not args.database_url:
        raise SystemExit("DATABASE_URL is required")

    print(json.dumps(import_to_postgres(args.data, args.web_dir, args.database_url, args.replace), indent=2))


if __name__ == "__main__":
    main()
