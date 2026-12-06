"""Render docs/architecture.png (a static copy of the Mermaid diagram in docs/architecture.md)."""

from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch

OUT = Path(__file__).resolve().parent.parent / "docs" / "architecture.png"
BLUE, SOFT, TEXT, GREY = "#1f63d6", "#e8f0fd", "#1c2b3a", "#5d6f82"

stages = [
    ("1. Import", "Git URL (https only)\nor local folder\nskip binaries, .env,\nsymlinks", "app/ingest.py"),
    ("2. Prepare", "Redact secrets\nCode-aware chunking\n(ast / regex / headings)\n+ metadata", "app/security.py\napp/chunker.py"),
    ("3. Index", "FAISS vectors (MiniLM)\nBM25 keyword index\nchunks.json metadata", "app/index.py"),
    ("4. Retrieve", "Filters -> vector + BM25\n-> Reciprocal Rank Fusion\n-> cross-encoder rerank", "app/retrieval.py"),
    ("5. Answer", "Claude (if API key)\nor extractive answer\nwith [n] citations", "app/generate.py"),
]

fig, ax = plt.subplots(figsize=(15, 5.2), dpi=150)
ax.set_xlim(0, 15)
ax.set_ylim(0, 5.2)
ax.axis("off")
fig.patch.set_facecolor("white")

w, h, gap, y = 2.5, 2.4, 0.5, 2.3
for i, (title, body, files) in enumerate(stages):
    x = 0.3 + i * (w + gap)
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.02,rounding_size=0.12",
                                fc=SOFT, ec=BLUE, lw=1.4))
    ax.text(x + w / 2, y + h - 0.3, title, ha="center", va="center", fontsize=12, weight="bold", color=BLUE)
    ax.text(x + w / 2, y + h / 2 - 0.1, body, ha="center", va="center", fontsize=9, color=TEXT, linespacing=1.4)
    ax.text(x + w / 2, y - 0.3, files, ha="center", va="top", fontsize=8, color=GREY, family="monospace")
    if i < len(stages) - 1:
        ax.add_patch(FancyArrowPatch((x + w, y + h / 2), (x + w + gap, y + h / 2),
                                     arrowstyle="-|>", mutation_scale=14, color=BLUE, lw=1.4))

bottom = [("Web UI / FastAPI\napp/main.py, app/static", 6.0), ("SQLite feedback + query log\napp/feedback.py", 9.0),
          ("Evaluation dashboard\n+ eval/run_eval.py report", 12.0)]
for label, x in bottom:
    ax.add_patch(FancyBboxPatch((x, 0.2), 2.6, 0.8, boxstyle="round,pad=0.02,rounding_size=0.1",
                                fc="white", ec=BLUE, lw=1.2))
    ax.text(x + 1.3, 0.6, label, ha="center", va="center", fontsize=8.5, color=TEXT)
ax.add_patch(FancyArrowPatch((13.55, y), (7.3, 1.0), arrowstyle="-|>", mutation_scale=12, color=BLUE,
                             connectionstyle="arc3,rad=-0.15"))
ax.add_patch(FancyArrowPatch((8.6, 0.6), (9.0, 0.6), arrowstyle="-|>", mutation_scale=12, color=BLUE))
ax.add_patch(FancyArrowPatch((11.6, 0.6), (12.0, 0.6), arrowstyle="-|>", mutation_scale=12, color=BLUE))
ax.text(7.5, 5.0, "Codebase RAG Assistant - architecture", ha="center", fontsize=14, weight="bold", color=TEXT)

fig.savefig(OUT, bbox_inches="tight", facecolor="white")
print(f"Wrote {OUT}")
