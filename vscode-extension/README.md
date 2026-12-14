# Xyrus — Local Codebase RAG & Studio (Windows & macOS)

A **100% local, private AI codebase assistant** right inside VS Code, powered by **Ollama**, **FAISS**, **BM25**, and cross-encoder reranking.

## Features
- **Zero-Friction 1-Click Auto Setup (Windows & macOS)**: Automatically detects or installs **Python 3.11+**, **Ollama**, and backend packages (no Git required), starts the local Ollama daemon, pulls `bge-m3:latest` + your chosen coding model (`qwen2.5-coder:3b`, `qwen2.5-coder:7b`, `qwen3:4b`, `gemma3:4b`, or any custom model), starts the Xyrus server, auto-indexes your open VS Code workspace, and opens **Xyrus Studio** directly in the main editor.
- **Hybrid RAG + NER & Intent Recognition**: Ask questions about your codebase with grounded citations, get full-repo architectural summaries (`repo_map`), or ask general questions without unrelated sources.
- **Inline Single-File & Multi-File AI Edits**: Review line-by-line diffs with automatic syntax verification (`ast.parse`, `node --check`, `json.loads`), self-repair, **Allow & Save**, and **Revert to Original**.
- **Talk Mode**: Offline voice input (`faster-whisper`) + natural voice replies.
- **Live Cross-Platform Telemetry**: Real-time CPU / RAM / GPU monitor (`Ctrl+J` / `Cmd+J`) on Windows (NVIDIA GPU) and macOS (Apple Silicon Metal Unified Memory).

## Quick Start
1. Click the **Xyrus** icon in the VS Code Activity Bar (left sidebar).
2. Pick your preferred Ollama model and click **1-Click Install & Open Xyrus Studio**.
3. Everything installs cleanly into `~/.xyrus-backend` and opens automatically inside VS Code.
