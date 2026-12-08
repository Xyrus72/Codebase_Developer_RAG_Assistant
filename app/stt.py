"""Offline Speech-to-Text using faster-whisper (CPU int8, zero GPU VRAM)."""

from __future__ import annotations

import io
import os
import threading

import av
import numpy as np

WHISPER_MODEL = os.environ.get("CODERAG_WHISPER_MODEL", "base")

_model = None
_lock = threading.Lock()


def get_whisper():
    global _model
    with _lock:
        if _model is None:
            from faster_whisper import WhisperModel
            _model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
        return _model


def _decode_16k_mono(data: bytes) -> np.ndarray:
    """Decode browser audio (webm/opus, wav, ogg, mp3, ...) into 16kHz mono float32."""
    resampler = av.audio.resampler.AudioResampler(format="fltp", layout="mono", rate=16000)
    chunks = []
    with av.open(io.BytesIO(data)) as container:
        for frame in container.decode(audio=0):
            for out in resampler.resample(frame):
                chunks.append(out.to_ndarray().reshape(-1))
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32, copy=False)


def transcribe_bytes(data: bytes, filename: str = "audio.webm") -> dict:
    audio = _decode_16k_mono(data)
    if audio.size == 0:
        return {"text": "", "language": ""}
    model = get_whisper()
    segments, info = model.transcribe(audio, vad_filter=True, beam_size=2)
    text = " ".join(s.text.strip() for s in segments if s.text.strip()).strip()
    return {"text": text, "language": getattr(info, "language", "") or ""}
