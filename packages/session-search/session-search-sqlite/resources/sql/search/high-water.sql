-- Record the highest allocated document id before reading append-only postings.
SELECT coalesce(max(doc_id), 0) AS through FROM docs;
