# Start the Codebase RAG Assistant on http://127.0.0.1:8000
# Make sure Ollama is running locally (ollama serve) with bge-m3:latest and qwen2.5-coder:3b pulled.
Set-Location $PSScriptRoot
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
