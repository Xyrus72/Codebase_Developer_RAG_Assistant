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


def transcribe_array(audio: np.ndarray) -> dict:
    if audio.size < 1600:
        return {"text": "", "language": ""}
    model = get_whisper()
    segments, info = model.transcribe(audio, vad_filter=True, beam_size=2)
    text = " ".join(s.text.strip() for s in segments if s.text.strip()).strip()
    return {"text": text, "language": getattr(info, "language", "") or ""}


def transcribe_bytes(data: bytes, filename: str = "audio.webm") -> dict:
    audio = _decode_16k_mono(data)
    if audio.size == 0:
        return {"text": "", "language": ""}
    return transcribe_array(audio)


_rec_lock = threading.Lock()
_rec_stream = None
_rec_frames: list[np.ndarray] = []


def start_native_recording() -> dict:
    """Start recording 16kHz mono audio directly from the OS microphone (works inside VS Code Webviews)."""
    global _rec_stream, _rec_frames
    try:
        import sounddevice as sd
    except Exception as exc:
        raise RuntimeError(
            f"Native microphone library unavailable ({exc}). On macOS run 'brew install portaudio' and grant Microphone access to VS Code."
        ) from exc

    with _rec_lock:
        if _rec_stream is not None:
            try:
                _rec_stream.stop()
                _rec_stream.close()
            except Exception:
                pass
            _rec_stream = None
        _rec_frames = []

        def _cb(indata, frames, time_info, status):
            _rec_frames.append(indata[:, 0].copy())

        try:
            _rec_stream = sd.InputStream(samplerate=16000, channels=1, dtype="float32", callback=_cb)
            _rec_stream.start()
        except Exception as exc:
            _rec_stream = None
            raise RuntimeError(
                f"Could not access microphone ({exc}). Check OS Microphone permissions for VS Code / Terminal."
            ) from exc
    return {"recording": True}


def stop_native_recording() -> dict:
    """Stop OS microphone recording and transcribe offline with faster-whisper."""
    global _rec_stream, _rec_frames
    with _rec_lock:
        stream = _rec_stream
        _rec_stream = None
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:
                pass
        frames = _rec_frames
        _rec_frames = []
    if not frames:
        return {"text": "", "language": ""}
    audio = np.concatenate(frames).astype(np.float32, copy=False)
    return transcribe_array(audio)
