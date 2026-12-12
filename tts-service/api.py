import os
import io
import tempfile
from fastapi import FastAPI, HTTPException, UploadFile, File, Form
from fastapi.responses import Response
from pydantic import BaseModel
import soundfile as sf
from tts_engine import TTSEngine

app = FastAPI(title="Qwen TTS API")
engine = None
ALLOWED_AUDIO_EXTENSIONS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".webm"}

class SynthesizeRequest(BaseModel):
    key: str
    text: str
    language: str = "Auto"
    max_new_tokens: int = 2048
    do_sample: bool = True
    top_k: int = 10
    top_p: float = 0.8
    temperature: float = 0.5
    repetition_penalty: float = 2.0
    subtalker_dosample: bool = True
    subtalker_top_k: int = 50
    subtalker_top_p: float = 1.0
    subtalker_temperature: float = 0.9

@app.on_event("startup")
def startup():
    global engine
    engine = TTSEngine()

@app.post("/synthesize")
def synthesize(req: SynthesizeRequest):
    try:
        gen_kwargs = req.dict(exclude={"key", "text", "language"})
        audio, sr = engine.synthesize(req.text, req.key, language=req.language, **gen_kwargs)
        buf = io.BytesIO()
        sf.write(buf, audio, sr, format='WAV')
        buf.seek(0)
        return Response(content=buf.read(), media_type="audio/wav")
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/voices")
def create_voice(
    key: str = Form(...),
    ref_text: str = Form(""),
    x_vector_only_mode: bool = Form(False),
    ref_audio: UploadFile = File(...)
):
    if not key.strip():
        raise HTTPException(status_code=400, detail="Voice key is required")
    if not x_vector_only_mode and not ref_text.strip():
        raise HTTPException(status_code=400, detail="Reference transcript is required")
    suffix = os.path.splitext(ref_audio.filename or "")[1].lower()
    if suffix not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Unsupported audio extension")
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(ref_audio.file.read())
        tmp_path = tmp.name
    try:
        engine.voice_store.save_voice(key, tmp_path, ref_text, x_vector_only_mode)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        os.unlink(tmp_path)
    return {"status": "ok", "key": key}

@app.post("/voices/{key}/bake")
def bake_voice(key: str):
    try:
        result = engine.bake_voice(key)
        result["prompt_path"] = engine.voice_store.load_prompt(key)
        return result
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/voices")
def list_voices():
    return engine.voice_store.list_voices()

@app.get("/voices/status")
def list_voice_status():
    return engine.voice_store.list_voice_details()

@app.get("/model")
def current_model():
    return {"model": engine.model_path, "model_size": engine.model_size}

@app.put("/voices/{key}")
def update_voice(
    key: str,
    ref_text: str | None = Form(None),
    ref_audio: UploadFile | None = File(None),
):
    tmp_path = None
    try:
        if ref_audio is not None:
            suffix = os.path.splitext(ref_audio.filename or "")[1].lower()
            if suffix not in ALLOWED_AUDIO_EXTENSIONS:
                raise HTTPException(status_code=400, detail="Unsupported audio extension")
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp.write(ref_audio.file.read())
                tmp_path = tmp.name
        return engine.update_voice(key, ref_text=ref_text, ref_audio_path=tmp_path)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.unlink(tmp_path)

@app.delete("/voices/{key}")
def delete_voice(key: str):
    try:
        engine.delete_voice(key)
        return {"status": "ok"}
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
