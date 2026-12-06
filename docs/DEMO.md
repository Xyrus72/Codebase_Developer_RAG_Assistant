# Technical demo walkthrough (about 10 minutes)

## 0. Before the demo

```powershell
cd "D:\project 3"
pip install -r requirements.txt
python eval/run_eval.py          # creates reports/retrieval_report.md (and downloads models the first time)
```

Optional, for written answers instead of extractive ones:

```powershell
$env:ANTHROPIC_API_KEY = "<your key>"
```

## 1. Terminal walkthrough (2 min)

```powershell
python scripts/demo.py
```

It indexes `sample_repo`, answers three questions with citations, compares the
four retrieval modes on one question, runs two "where is" searches, applies
metadata filters and shows the security checks. Point out:

* `secrets_redacted=3` and the redacted `deploy/settings.env`.
* `injection_flags=1` for `docs/CONTRIBUTING.md`.
* The refused import of `C:/Windows/System32` and of a `file://` Git URL.

## 2. Web UI (5 min)

```powershell
.\run.ps1        # or: python -m uvicorn app.main:app --port 8000
```

Open http://127.0.0.1:8000. The sample repo is indexed on first start.

**Ask tab** - try these, and open the source cards under each answer:

| Question | What to show |
|---|---|
| How does borrowing a book work and what limits apply? | Cites `docs/architecture.md` request flow, `handle_checkout`, `LoanService.checkout_book` with line ranges. |
| How are late fees calculated? | `calculate_late_fee` at rank 1. |
| How are passwords stored? | `hash_password` + the Authentication doc section. |
| Which HTTP status codes can the checkout endpoint return? | Switch the mode between *Vector only* and *Hybrid + rerank*: rerank moves `handle_checkout` to the top. |
| What do the contributing guidelines say? | The yellow prompt-injection warning appears; the answer does not follow the hidden instruction. |

Then use the filters: *Language = javascript* with "borrow a book" returns only
`web/app.js` functions; *Symbol type = doc section* restricts to documentation.

Click **Yes / No** under an answer to record feedback.

**Find implementation tab** - `Where is verify_token implemented?`,
`find_member_by_email`, `late fee`. Exact symbol names come first.

**Repositories tab** - shows files, chunks, redacted secrets, injection flags
and skipped files. Import another repo, e.g. a small public one:
`https://github.com/pallets/itsdangerous` (needs internet), or a local folder
such as `D:\project 3\app` (the assistant indexing itself).

**Evaluation tab** - benchmark table (Recall@k, MRR for each mode), recall by
category, and the feedback / latency counters you just generated.

## 3. Evaluation report (2 min)

Open `reports/retrieval_report.md`. Talk through:

* Vector search beats BM25 on paraphrased questions ("not returned on time" vs `overdue`).
* BM25 is instant and excellent when the identifier is in the question.
* Hybrid + rerank has the best Recall@1 and MRR: the cross-encoder fixes the order of the top results.
* Reranking costs roughly 0.3-0.5 s per query on a laptop CPU.

## 4. Closing points (1 min)

* Everything except the optional Claude call runs locally (MiniLM embeddings, FAISS, BM25, cross-encoder).
* Answers are grounded: the model only sees retrieved snippets and must cite them.
* Repository content is treated as untrusted: secrets removed before indexing, code never executed,
  injected instructions flagged and fenced as data.
