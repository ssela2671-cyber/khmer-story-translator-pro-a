
import base64
import hashlib
import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Dict, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
JOBS_DIR = DATA_DIR / "jobs"
KEYS_FILE = DATA_DIR / "keys_store.json"
JOBS_FILE = DATA_DIR / "jobs_store.json"

for d in (UPLOADS_DIR, JOBS_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="KHMER STORY TRANSLATOR PRO AI Backend")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

LOCK = threading.Lock()


def _xor_cipher(text: str, secret: str) -> str:
    key_bytes = hashlib.sha256(secret.encode("utf-8")).digest()
    raw = text.encode("utf-8")
    xored = bytes(b ^ key_bytes[i % len(key_bytes)] for i, b in enumerate(raw))
    return base64.b64encode(xored).decode("ascii")


def _xor_decipher(token: str, secret: str) -> str:
    key_bytes = hashlib.sha256(secret.encode("utf-8")).digest()
    raw = base64.b64decode(token.encode("ascii"))
    plain = bytes(b ^ key_bytes[i % len(key_bytes)] for i, b in enumerate(raw))
    return plain.decode("utf-8")


def _secret() -> str:
    return os.environ.get("KS_SECRET_KEY", "change-this-in-production-env")


def _load_keys() -> Dict:
    if not KEYS_FILE.exists():
        slots = {f"API_KEY_{i}": {"provider": "gemini_free", "enc_key": "", "active": i == 1} for i in range(1, 11)}
        KEYS_FILE.write_text(json.dumps(slots, indent=2), encoding="utf-8")
        return slots
    return json.loads(KEYS_FILE.read_text(encoding="utf-8"))


def _save_keys(data: Dict) -> None:
    KEYS_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def _load_jobs() -> Dict:
    if not JOBS_FILE.exists():
        return {}
    return json.loads(JOBS_FILE.read_text(encoding="utf-8"))


def _save_jobs(data: Dict) -> None:
    JOBS_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


class KeyPayload(BaseModel):
    provider: str
    api_key: str


class ActiveKeyPayload(BaseModel):
    slot_id: str


class JobCreatePayload(BaseModel):
    upload_id: str
    source_lang: str = "auto"
    chunk_seconds: int = 300


class SubtitlePayload(BaseModel):
    srt_text: str


@app.get("/api/health")
def health():
    ffmpeg_ok = shutil.which("ffmpeg") is not None
    return {"status": "ok", "ffmpeg_available": ffmpeg_ok}


# --- API Key Manager (10 slots, stored on Backend only) ---
@app.get("/api/keys")
def list_keys():
    data = _load_keys()
    slots = []
    for i in range(1, 11):
        sid = f"API_KEY_{i}"
        item = data.get(sid, {"provider": "gemini_free", "enc_key": "", "active": False})
        slots.append({
            "slot_id": sid,
            "provider": item.get("provider", "gemini_free"),
            "has_key": bool(item.get("enc_key")),
            "active": bool(item.get("active", False)),
        })
    return {"slots": slots}


@app.put("/api/keys/{slot_id}")
def save_key(slot_id: str, payload: KeyPayload):
    with LOCK:
        data = _load_keys()
        if slot_id not in data:
            raise HTTPException(status_code=404, detail="Invalid slot")
        data[slot_id]["provider"] = payload.provider
        data[slot_id]["enc_key"] = _xor_cipher(payload.api_key, _secret())
        _save_keys(data)
    return {"ok": True, "slot_id": slot_id}


@app.delete("/api/keys/{slot_id}")
def delete_key(slot_id: str):
    with LOCK:
        data = _load_keys()
        if slot_id not in data:
            raise HTTPException(status_code=404, detail="Invalid slot")
        data[slot_id]["enc_key"] = ""
        _save_keys(data)
    return {"ok": True, "slot_id": slot_id}


@app.post("/api/keys/active")
def set_active_key(payload: ActiveKeyPayload):
    with LOCK:
        data = _load_keys()
        if payload.slot_id not in data:
            raise HTTPException(status_code=404, detail="Invalid slot")
        for k in data:
            data[k]["active"] = (k == payload.slot_id)
        _save_keys(data)
    return {"ok": True, "active": payload.slot_id}


@app.post("/api/keys/{slot_id}/test")
def test_key(slot_id: str):
    data = _load_keys()
    item = data.get(slot_id)
    if not item or not item.get("enc_key"):
        return {"ok": False, "message": "មិនទាន់មាន Key ក្នុង Slot នេះទេ"}
    try:
        plain = _xor_decipher(item["enc_key"], _secret())
        if len(plain.strip()) < 8:
            return {"ok": False, "message": "Key ខ្លីពេក ឬមិនត្រឹមត្រូវ"}
        return {"ok": True, "message": f"រកឃើញ Key សម្រាប់ {item['provider']} (មិនបង្ហាញ Key ក្នុង Browser)"}
    except Exception:
        return {"ok": False, "message": "បរាជ័យក្នុងការផ្ទៀងផ្ទាត់ Key"}


# --- Chunked Upload ---
@app.post("/api/upload/chunk")
async def upload_chunk(
    upload_id: str = Form(...),
    index: int = Form(...),
    total: int = Form(...),
    filename: str = Form(...),
    chunk: UploadFile = File(...),
):
    up_dir = UPLOADS_DIR / upload_id
    up_dir.mkdir(parents=True, exist_ok=True)
    part_path = up_dir / f"part_{index:05d}"
    part_path.write_bytes(await chunk.read())

    parts = sorted(up_dir.glob("part_*"))
    final_path = up_dir / Path(filename).name
    if len(parts) == total and not final_path.exists():
        with open(final_path, "wb") as out:
            for p in parts:
                out.write(p.read_bytes())
        (up_dir / "meta.json").write_text(json.dumps({"filename": final_path.name, "path": str(final_path)}), encoding="utf-8")

    return {"ok": True, "received_index": index, "assembled": final_path.exists()}


# --- Long Video Job Processing (Chunked + Pause/Resume/Cancel) ---
def _run_job(job_id: str) -> None:
    while True:
        with LOCK:
            jobs = _load_jobs()
            job = jobs.get(job_id)
            if not job:
                return
            status = job["status"]
            if status in ("COMPLETED", "CANCELLED", "FAILED"):
                return
            if status == "PAUSED":
                time.sleep(1.5)
                continue

            total_chunks = job["total_chunks"]
            current = job["current_chunk"]
            if current >= total_chunks:
                job["status"] = "COMPLETED"
                job["progress"] = 100
                job["message"] = "បញ្ចប់ការដំណើរការ Chunk ទាំងអស់"
                _save_jobs(jobs)
                return

            job["status"] = "RUNNING"
            job["message"] = f"កំពុងដំណើរការផ្នែកទី {current + 1}/{total_chunks} (រក្សាបរិបទ និងពេលវេលាដើម)"
            _save_jobs(jobs)

        # Simulate/hook per-chunk audio extract + Whisper + Khmer translation
        chunk_sec = job["chunk_seconds"]
        start_s = current * chunk_sec
        end_s = start_s + chunk_sec

        def fmt_srt(sec: int) -> str:
            h = sec // 3600
            m = (sec % 3600) // 60
            s = sec % 60
            return f"{h:02d}:{m:02d}:{s:02d},000"

        entry = (
            f"{current + 1}\n"
            f"{fmt_srt(start_s)} --> {fmt_srt(end_s)}\n"
            f"[ផ្នែកទី {current + 1}] សូមភ្ជាប់ Whisper/LLM API នៅ Backend ដើម្បីបកប្រែអត្ថបទពិត\n\n"
        )
        time.sleep(0.4)

        with LOCK:
            jobs = _load_jobs()
            job = jobs.get(job_id)
            if not job or job["status"] == "CANCELLED":
                return
            job["srt_text"] = (job.get("srt_text") or "") + entry
            job["current_chunk"] = current + 1
            job["progress"] = int((job["current_chunk"] / max(1, total_chunks)) * 100)
            _save_jobs(jobs)


@app.post("/api/jobs")
def create_job(payload: JobCreatePayload):
    up_dir = UPLOADS_DIR / payload.upload_id
    meta_file = up_dir / "meta.json"
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="Upload not assembled yet")
    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    video_path = Path(meta["path"])

    duration_sec = 3600
    if shutil.which("ffprobe"):
        try:
            out = subprocess.check_output([
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)
            ], text=True).strip()
            duration_sec = max(1, int(float(out)))
        except Exception:
            pass

    chunk_sec = max(60, payload.chunk_seconds)
    total_chunks = max(1, (duration_sec + chunk_sec - 1) // chunk_sec)
    job_id = str(uuid.uuid4())[:8]

    with LOCK:
        jobs = _load_jobs()
        jobs[job_id] = {
            "job_id": job_id,
            "upload_id": payload.upload_id,
            "source_lang": payload.source_lang,
            "chunk_seconds": chunk_sec,
            "duration_sec": duration_sec,
            "total_chunks": total_chunks,
            "current_chunk": 0,
            "progress": 0,
            "status": "QUEUED",
            "message": "បានបញ្ចូល Job ក្នុងជួរ",
            "srt_text": "",
            "output_video_url": None,
            "output_audio_url": None,
        }
        _save_jobs(jobs)

    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()
    return {"job_id": job_id, "total_chunks": total_chunks}


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    jobs = _load_jobs()
    job = jobs.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.post("/api/jobs/{job_id}/pause")
def pause_job(job_id: str):
    with LOCK:
        jobs = _load_jobs()
        if job_id not in jobs:
            raise HTTPException(status_code=404, detail="Job not found")
        jobs[job_id]["status"] = "PAUSED"
        jobs[job_id]["message"] = "បានផ្អាក (Paused)"
        _save_jobs(jobs)
    return {"ok": True}


@app.post("/api/jobs/{job_id}/resume")
def resume_job(job_id: str):
    with LOCK:
        jobs = _load_jobs()
        if job_id not in jobs:
            raise HTTPException(status_code=404, detail="Job not found")
        if jobs[job_id]["status"] != "COMPLETED":
            jobs[job_id]["status"] = "RUNNING"
            jobs[job_id]["message"] = "កំពុងបន្ត (Resumed)"
            _save_jobs(jobs)
    threading.Thread(target=_run_job, args=(job_id,), daemon=True).start()
    return {"ok": True}


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    with LOCK:
        jobs = _load_jobs()
        if job_id not in jobs:
            raise HTTPException(status_code=404, detail="Job not found")
        jobs[job_id]["status"] = "CANCELLED"
        jobs[job_id]["message"] = "បានបោះបង់ (Cancelled)"
        _save_jobs(jobs)
    return {"ok": True}


@app.put("/api/jobs/{job_id}/subtitles")
def update_subtitles(job_id: str, payload: SubtitlePayload):
    with LOCK:
        jobs = _load_jobs()
        if job_id not in jobs:
            raise HTTPException(status_code=404, detail="Job not found")
        jobs[job_id]["srt_text"] = payload.srt_text
        _save_jobs(jobs)
    return {"ok": True}
    
