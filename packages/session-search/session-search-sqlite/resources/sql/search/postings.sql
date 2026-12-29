-- The posting table is selected by query type. The query and depth are bound values.
SELECT ranked.doc_id, ranked.time
FROM {{table}} AS posting CROSS JOIN docs AS ranked ON ranked.posting_id = posting.rowid
WHERE {{table}} MATCH ? AND ranked.doc_id > ?
ORDER BY ranked.time DESC, ranked.doc_id DESC LIMIT ?;
