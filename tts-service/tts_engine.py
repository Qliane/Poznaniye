import re
import numpy as np
import torch
import soundfile as sf
from getModel import getModel
from libs.QwenTTS.qwen_tts import Qwen3TTSModel
from voice_store import VoiceStore

BREAK_PATTERN = re.compile(r'<break\s+time="(\d+)"\s*/>')

class TTSEngine:
    def __init__(self, model_name="base", device="cuda:0", voice_store_dir="voices"):
        self.device = device
        model_provider = getModel(model_name)
        model_path = model_provider.getModel()
        self.model = Qwen3TTSModel.from_pretrained(
            model_path,
            trust_remote_code=True,
            device_map=device,
            dtype=torch.bfloat16,
            attn_implementation="flash_attention_2",
        )
        self.voice_store = VoiceStore(voice_store_dir)
        self._prompt_cache = {}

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
        prompt = self.model.create_voice_clone_prompt(
            ref_audio=meta["ref_audio"],
            ref_text=meta["ref_text"],
            x_vector_only_mode=meta["x_vector_only_mode"],
        )
        self._prompt_cache[voice_key] = prompt
        return prompt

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

    def synthesize(self, text, voice_key, **gen_kwargs):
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
                    language="Russian",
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