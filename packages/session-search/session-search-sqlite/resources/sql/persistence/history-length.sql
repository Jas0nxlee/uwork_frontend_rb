-- Check the length before hashing a new history for reuse.
SELECT session_key FROM stored_sessions
WHERE stored_count = ? AND revision IS NOT NULL AND inherited = 0 LIMIT 1;
