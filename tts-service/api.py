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

class SynthesizeRequest(BaseModel):
    key: str
    text: str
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
        gen_kwargs = req.dict(exclude={"key", "text"})
        audio, sr = engine.synthesize(req.text, req.key, **gen_kwargs)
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
    ref_text: str = Form(...),
    x_vector_only_mode: bool = Form(False),
    ref_audio: UploadFile = File(...)
):
    with tempfile.NamedTemporaryFile(delete=False, suffix=os.path.splitext(ref_audio.filename)[1]) as tmp:
        tmp.write(ref_audio.file.read())
        tmp_path = tmp.name
    try:
        engine.voice_store.save_voice(key, tmp_path, ref_text, x_vector_only_mode)
    finally:
        os.unlink(tmp_path)
    return {"status": "ok", "key": key}

@app.get("/voices")
def list_voices():
    return engine.voice_store.list_voices()