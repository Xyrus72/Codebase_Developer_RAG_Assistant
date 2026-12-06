# Retrieval-quality report

Generated 2026-11-19 12:08 by `python eval/run_eval.py`.

* Repository: `sample_repo` (17 files, 94 chunks)
* Questions: 26 (see `eval/benchmark.json`)
* Embedding model: `sentence-transformers/all-MiniLM-L6-v2`; reranker: `cross-encoder/ms-marco-MiniLM-L-6-v2`

## Overall

| Mode | recall@1 | recall@3 | recall@5 | recall@10 | mrr@10 | file_recall@5 | avg latency (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|
| vector | 0.577 | 0.846 | 0.923 | 0.962 | 0.717 | 0.962 | 6.5 |
| bm25 | 0.538 | 0.615 | 0.692 | 0.885 | 0.618 | 0.962 | 0.2 |
| hybrid | 0.615 | 0.808 | 0.846 | 0.923 | 0.714 | 1.000 | 6.3 |
| hybrid_rerank | 0.692 | 0.846 | 0.846 | 0.923 | 0.774 | 0.962 | 354.6 |

## Recall@5 by question category

| Category | vector | bm25 | hybrid | hybrid_rerank |
|---|---:|---:|---:|---:|
| api | 0.75 | 0.75 | 0.75 | 1.00 |
| architecture | 1.00 | 1.00 | 1.00 | 1.00 |
| configuration | 1.00 | 1.00 | 1.00 | 1.00 |
| frontend | 0.50 | 0.00 | 0.50 | 0.50 |
| implementation | 1.00 | 0.55 | 0.82 | 0.73 |
| tests | 1.00 | 1.00 | 1.00 | 1.00 |
| where-is | 1.00 | 1.00 | 1.00 | 1.00 |

## Rank of the first correct result per question

`-` means not found in the top 10.

| ID | Question | vector | bm25 | hybrid | hybrid_rerank |
|---|---|---:|---:|---:|---:|
| q01 | How does borrowing a book work and what limits are enforced? | 3 | 5 | 3 | 8 |
| q02 | How is the late fee computed for an overdue return? | 1 | 1 | 1 | 1 |
| q03 | What happens when a member tries to extend a loan that is already late? | 4 | - | - | - |
| q04 | How are user passwords hashed and stored? | 2 | 4 | 3 | 3 |
| q05 | How is a login password checked against the stored hash? | 1 | 1 | 1 | 1 |
| q06 | How are session tokens signed and validated, and when do they expire? | 1 | 6 | 1 | 2 |
| q07 | How does catalogue search rank results? | 3 | 10 | 6 | 6 |
| q08 | How is the data written to disk without corrupting the file if the process crashes? | 2 | - | 4 | 2 |
| q09 | How are dates restored when the JSON file is read back? | 4 | 1 | 1 | 1 |
| q10 | Who gets e-mailed about books that were not returned on time? | 1 | 10 | 3 | 1 |
| q11 | How is the number of days a loan is overdue calculated? | 1 | 1 | 1 | 1 |
| q12 | Which code rejects requests that have no valid bearer token? | 1 | 1 | 1 | 1 |
| q13 | How does the router match a URL to a handler and extract path parameters? | 1 | 1 | 1 | 1 |
| q14 | Which HTTP status codes can the checkout endpoint return? | 7 | 10 | 7 | 1 |
| q15 | What does the login endpoint return? | 2 | 2 | 1 | 1 |
| q16 | Which environment variables configure the server? | 3 | 2 | 2 | 2 |
| q17 | What is the maximum number of books a member can hold at once? | 1 | 1 | 1 | 1 |
| q18 | What are the layers of the application and what does each one do? | 1 | 1 | 1 | 1 |
| q19 | Walk me through the request flow when someone borrows a book. | 1 | 1 | 1 | 1 |
| q20 | What third-party dependencies does the project need? | 1 | 1 | 1 | 1 |
| q21 | Which JavaScript function sends the borrow request from the browser? | 2 | 7 | 2 | 1 |
| q22 | How are search results displayed in the web page? | - | - | - | - |
| q23 | Where is verify_token implemented? | 1 | 1 | 1 | 1 |
| q24 | Where is the overdue loans list built? | 1 | 1 | 1 | 1 |
| q25 | Where is the member looked up by e-mail address? | 1 | 1 | 1 | 1 |
| q26 | Is there a test that checks the loan limit? | 1 | 1 | 1 | 1 |

## Reading the results

* Best MRR@10: **hybrid_rerank** (0.774).
* BM25 is strong when the question contains an identifier (`verify_token`), weak on paraphrases.
* Vector search handles paraphrases ("not returned on time" -> overdue) but can miss exact names.
* Hybrid (Reciprocal Rank Fusion) merges both rankings. When BM25 is much weaker than vector search on
  a question set (many paraphrased questions), equal-weight fusion can pull good vector hits down;
  compare the `hybrid` row with `vector` above to see whether that happened in this run.
* The cross-encoder reranker reads question and code together and mainly improves the top-1/top-3 order,
  at the cost of extra latency.
* The benchmark is small (one sample repo), so a difference of one question is about 4 percentage points.
