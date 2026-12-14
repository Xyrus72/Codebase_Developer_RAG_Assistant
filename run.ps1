# Start the Codebase RAG Assistant on http://127.0.0.1:8000
# Make sure Ollama is running locally (ollama serve) with bge-m3:latest and qwen2.5-coder:3b pulled.
Set-Location $PSScriptRoot
if (-not $env:CODERAG_ALLOWED_ROOTS) {
    $env:CODERAG_ALLOWED_ROOTS = "$PSScriptRoot;$env:USERPROFILE;D:\"
}
if (Test-Path ".\.venv\Scripts\python.exe") {
    .\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
} else {
    python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
}
