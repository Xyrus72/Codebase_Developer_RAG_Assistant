# Xyrus — Local Codebase RAG & Studio

A **100% local, private AI codebase assistant** right inside VS Code, powered by **Ollama**, **FAISS**, **BM25**, and cross-encoder reranking.

## Features
- **1-Click Auto Setup & Model Picker**: Automatically installs Python dependencies, pulls `bge-m3:latest` + your chosen Ollama model (`qwen2.5-coder:3b`, `qwen2.5-coder:7b`, `qwen3:4b`, `gemma3:4b`, or any custom model), and starts the local server.
- **Hybrid RAG + NER & Intent Recognition**: Ask questions about your codebase with grounded citations, or ask general questions without unrelated sources.
- **Inline Single-File & Multi-File AI Edits**: Review line-by-line diffs with automatic syntax verification (`ast.parse`, `node --check`, `json.loads`), self-repair, **Allow & Save**, and **Revert to Original**.
- **Talk Mode**: Offline voice input (`faster-whisper`) + natural voice replies.
- **Live Telemetry**: Real-time CPU / RAM / GPU ECG monitor (`Ctrl+J`).

## Quick Start
1. Install [Ollama](https://ollama.com/download) and Python 3.10+.
2. Click the **Xyrus** icon in the VS Code Activity Bar (left sidebar).
3. Pick your preferred Ollama model and click **Install & Start Xyrus**.
