INSERT INTO parking_lot (id, name, capacity, source_kind, time_granularity_minutes, metadata)
VALUES
  ('P-01', 'KLCC MAIN', 5500, 'historical_observed', 15, '{"timestamp_semantics":"naive_local","representative_spots":72}'::jsonb),
  ('P-02', 'NORTH DECK', 4200, 'simulated', 15, '{"timestamp_semantics":"naive_local","representative_spots":15}'::jsonb),
  ('P-03', 'SOUTH LOT', 3600, 'simulated', 15, '{"timestamp_semantics":"naive_local","representative_spots":15}'::jsonb)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  capacity = EXCLUDED.capacity,
  source_kind = EXCLUDED.source_kind,
  time_granularity_minutes = EXCLUDED.time_granularity_minutes,
  metadata = EXCLUDED.metadata;

INSERT INTO parking_spot (id, lot_id, code, kind, row_no, col_no, source_kind, metadata)
SELECT
  'P-01-' || chr(65 + row_no) || '-' || lpad((col_no + 1)::text, 2, '0'),
  'P-01',
  chr(65 + row_no) || '-' || lpad((col_no + 1)::text, 2, '0'),
  CASE
    WHEN row_no = 0 AND col_no < 2 THEN 'accessible'
    WHEN row_no = 5 AND col_no >= 10 THEN 'ev'
    ELSE 'standard'
  END,
  row_no,
  col_no,
  'simulated',
  '{"note":"Representative visualization; not a real bay sensor."}'::jsonb
FROM generate_series(0, 5) AS row_no
CROSS JOIN generate_series(0, 11) AS col_no
ON CONFLICT (id) DO NOTHING;

INSERT INTO parking_spot (id, lot_id, code, kind, row_no, col_no, source_kind, metadata)
SELECT
  'P-02-' || lpad((row_no * 3 + col_no + 1)::text, 2, '0'),
  'P-02',
  'N-' || lpad((row_no * 3 + col_no + 1)::text, 2, '0'),
  'standard',
  row_no,
  col_no,
  'simulated',
  '{"note":"Representative backup-lot visualization."}'::jsonb
FROM generate_series(0, 4) AS row_no
CROSS JOIN generate_series(0, 2) AS col_no
ON CONFLICT (id) DO NOTHING;

INSERT INTO parking_spot (id, lot_id, code, kind, row_no, col_no, source_kind, metadata)
SELECT
  'P-03-' || lpad((row_no * 3 + col_no + 1)::text, 2, '0'),
  'P-03',
  'S-' || lpad((row_no * 3 + col_no + 1)::text, 2, '0'),
  'standard',
  row_no,
  col_no,
  'simulated',
  '{"note":"Representative backup-lot visualization."}'::jsonb
FROM generate_series(0, 4) AS row_no
CROSS JOIN generate_series(0, 2) AS col_no
ON CONFLICT (id) DO NOTHING;
