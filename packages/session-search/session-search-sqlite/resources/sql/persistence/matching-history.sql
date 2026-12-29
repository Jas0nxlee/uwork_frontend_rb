-- A complete copy has every searchable field under its own owner up to the stored count.
SELECT session_key FROM stored_sessions
WHERE stored_count = ? AND prefix_hash = ? AND revision IS NOT NULL AND inherited = 0 LIMIT 1;
