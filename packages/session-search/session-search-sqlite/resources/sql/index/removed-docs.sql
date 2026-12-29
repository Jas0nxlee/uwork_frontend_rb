-- Each independently indexed history has at most one row per posting. Keep postings used by other copies.
SELECT d.posting_id AS doc_id, d.field FROM docs AS d
WHERE d.owner = ? AND d.seq >= ? AND d.seq < ?
  AND NOT EXISTS (SELECT 1 FROM docs AS other WHERE other.posting_id = d.posting_id AND other.doc_id <> d.doc_id);
