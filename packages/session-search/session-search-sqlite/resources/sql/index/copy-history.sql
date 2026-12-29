-- Preserve document order and independent candidate ids, sharing only the immutable FTS entries.
INSERT INTO docs (owner, seq, time, field, text, source_doc_id)
SELECT ?, seq, time, field, text, posting_id FROM docs WHERE owner = ? AND seq < ? ORDER BY doc_id;
