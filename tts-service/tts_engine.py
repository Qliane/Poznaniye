import re
import json
import os
import threading
from dataclasses import asdict
from pathlib import Path
import numpy as np
import torch
import soundfile as sf
from getModel import getModel
from libs.QwenTTS.qwen_tts import Qwen3TTSModel, VoiceClonePromptItem
from voice_store import VoiceStore

BREAK_PATTERN = re.compile(r'<break\s+time="(\d+)"\s*/>')
SERVICE_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG_PATH = SERVICE_DIR / "tts_config.json"


def load_tts_config(config_path=None):
    path = Path(config_path or os.getenv("TTS_CONFIG_PATH", DEFAULT_CONFIG_PATH))
    defaults = {
        "model_name": "base",
        "model_size": "1.7B",
        "device": "cuda:0",
        "voice_store_dir": "voices",
        "dtype": "bfloat16",
        "attn_implementation": "flash_attention_2",
    }
    if path.exists():
        with path.open("r", encoding="utf-8") as config_file:
            supplied = json.load(config_file)
        if not isinstance(supplied, dict):
            raise ValueError(f"TTS config must contain a JSON object: {path}")
        defaults.update(supplied)
    return defaults

class TTSEngine:
    def __init__(self, model_name=None, device=None, voice_store_dir=None, config_path=None):
        config = load_tts_config(config_path)
        model_name = model_name or config["model_name"]
        self.model_size = str(config["model_size"])
        self.device = device or config["device"]
        store_dir = voice_store_dir or config["voice_store_dir"]
        if not Path(store_dir).is_absolute():
            store_dir = str(SERVICE_DIR / store_dir)
        model_provider = getModel(model_name, self.model_size, config.get("model_path"))
        model_path = model_provider.getModel()
        if not model_path:
            raise ValueError(
                f"No model path resolved for Qwen TTS {self.model_size}. "
                "Set model_path in tts_config.json or QWEN_TTS_BASE_MODEL."
            )
        self.model_path = str(model_path)
        dtype = getattr(torch, config["dtype"], None)
        if dtype is None:
            raise ValueError(f"Unsupported torch dtype in TTS config: {config['dtype']}")
        self.model = Qwen3TTSModel.from_pretrained(
            self.model_path,
            trust_remote_code=True,
            device_map=self.device,
            dtype=dtype,
            attn_implementation=config["attn_implementation"],
        )
        self.voice_store = VoiceStore(store_dir)
        self._prompt_cache = {}
        self._model_lock = threading.RLock()

    def _get_sample_rate(self):
        if hasattr(self.model, 'sample_rate'):
            return self.model.sample_rate
        if hasattr(self.model, 'model') and hasattr(self.model.model, 'config'):
            if hasattr(self.model.model.config, 'sample_rate'):
                return self.model.model.config.sample_rate
        return 24000  # fallback

    def _get_prompt(self, voice_key):
        if voice_key in self._prompt_cache:
            return self._prompt_cache[voice_key]
        meta = self.voice_store.load_voice(voice_key)
        if not meta.get("is_baked"):
            raise ValueError(f"Voice '{voice_key}' has not been baked yet")
        if meta.get("baked_model") != self.model_path:
            raise ValueError(
                f"Voice '{voice_key}' was baked with a different TTS model; bake it again"
            )

        prompt_path = self.voice_store.load_prompt(voice_key)
        payload = torch.load(prompt_path, map_location="cpu", weights_only=True)
        if payload.get("model_path") != self.model_path:
            raise ValueError(
                f"Saved prompt for voice '{voice_key}' does not match the loaded TTS model"
            )
        items = payload.get("items")
        if not isinstance(items, list) or not items:
            raise ValueError(f"Saved prompt for voice '{voice_key}' is invalid")
        prompt = [
            VoiceClonePromptItem(
                ref_code=item.get("ref_code"),
                ref_spk_embedding=item["ref_spk_embedding"],
                x_vector_only_mode=bool(item["x_vector_only_mode"]),
                icl_mode=bool(item["icl_mode"]),
                ref_text=item.get("ref_text"),
            )
            for item in items
        ]
        self._prompt_cache[voice_key] = prompt
        return prompt

    def bake_voice(self, voice_key):
        with self._model_lock:
            meta = self.voice_store.load_voice(voice_key)
            prompt_items = self.model.create_voice_clone_prompt(
                ref_audio=meta["ref_audio"],
                ref_text=meta["ref_text"],
                x_vector_only_mode=meta["x_vector_only_mode"],
            )
            payload = {
                "format_version": 1,
                "model_path": self.model_path,
                "model_size": self.model_size,
                "items": [
                    {
                        **asdict(item),
                        "ref_code": item.ref_code.cpu() if item.ref_code is not None else None,
                        "ref_spk_embedding": item.ref_spk_embedding.cpu(),
                    }
                    for item in prompt_items
                ],
            }
            self.voice_store.save_prompt(voice_key, payload)
            self.voice_store.update_voice_meta(
                voice_key,
                is_baked=True,
                baked_model=self.model_path,
                baked_model_size=self.model_size,
            )
            self._prompt_cache.pop(voice_key, None)
            return {"key": voice_key, "model": self.model_path, "model_size": self.model_size}

    def update_voice(self, voice_key, ref_text=None, ref_audio_path=None):
        with self._model_lock:
            meta = self.voice_store.update_voice(
                voice_key,
                ref_text=ref_text,
                ref_audio_path=ref_audio_path,
            )
            self._prompt_cache.pop(voice_key, None)
            return meta

    def delete_voice(self, voice_key):
        with self._model_lock:
            meta = self.voice_store.delete_voice(voice_key)
            self._prompt_cache.pop(voice_key, None)
            return meta

    def _parse_breaks(self, text):
        parts = []
        last_end = 0
        for match in BREAK_PATTERN.finditer(text):
            start, end = match.span()
            if start > last_end:
                parts.append(("text", text[last_end:start]))
            duration_ms = int(match.group(1))
            parts.append(("break", duration_ms))
            last_end = end
        if last_end < len(text):
            parts.append(("text", text[last_end:]))
        return parts

    def synthesize(self, text, voice_key, language="Auto", **gen_kwargs):
        with self._model_lock:
            prompt = self._get_prompt(voice_key)
            parts = self._parse_breaks(text)
            sample_rate = self._get_sample_rate()
            audio_segments = []
            for part_type, content in parts:
                if part_type == "text":
                    if not content.strip():
                        continue
                    wavs, sr = self.model.generate_voice_clone(
                        text=content,
                        language=language,
                        voice_clone_prompt=prompt,
                        **gen_kwargs
                    )
                    sample_rate = sr
                    wav = wavs[0]
                    if isinstance(wav, torch.Tensor):
                        wav = wav.cpu().numpy()
                    audio_segments.append(wav)
                elif part_type == "break":
                    duration_samples = int(sample_rate * content / 1000)
                    silence = np.zeros(duration_samples, dtype=np.float32)
                    audio_segments.append(silence)
            if not audio_segments:
                return np.array([], dtype=np.float32), sample_rate
            final_audio = np.concatenate(audio_segments)
            return final_audio, sample_rate
