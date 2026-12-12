import os
import json
import re
import shutil
import tempfile

class VoiceStore:
    def __init__(self, base_dir="voices"):
        self.base_dir = base_dir
        os.makedirs(base_dir, exist_ok=True)

    def save_voice(self, key, ref_audio_path, ref_text, x_vector_only_mode=False):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key):
            raise ValueError("Voice key may contain only letters, numbers, '_' and '-'")
        voice_dir = os.path.join(self.base_dir, key)
        if os.path.exists(voice_dir):
            raise ValueError(f"Voice with key '{key}' already exists")
        os.makedirs(voice_dir)
        ext = os.path.splitext(ref_audio_path)[1]
        dest_audio = os.path.join(voice_dir, f"ref_audio{ext}")
        try:
            shutil.copy2(ref_audio_path, dest_audio)
        except Exception:
            shutil.rmtree(voice_dir, ignore_errors=True)
            raise
        meta = {
            "key": key,
            "ref_audio": dest_audio,
            "ref_text": ref_text,
            "x_vector_only_mode": x_vector_only_mode,
            "is_baked": False,
            "baked_model": None,
        }
        self._save_meta(voice_dir, meta)
        return key

    def load_voice(self, key):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key):
            raise KeyError(f"Invalid voice key '{key}'")
        voice_dir = os.path.join(self.base_dir, key)
        meta_path = os.path.join(voice_dir, "meta.json")
        if not os.path.exists(meta_path):
            raise KeyError(f"Voice '{key}' not found")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        ref_audio = meta.get("ref_audio")
        if ref_audio and not os.path.isabs(ref_audio):
            candidate = os.path.abspath(ref_audio)
            if not os.path.isfile(candidate):
                candidate = os.path.join(voice_dir, os.path.basename(ref_audio))
            meta["ref_audio"] = candidate
        return meta

    def save_prompt(self, key, payload):
        voice_dir = os.path.join(self.base_dir, key)
        if not os.path.isdir(voice_dir):
            raise KeyError(f"Voice '{key}' not found")
        fd, temporary_path = tempfile.mkstemp(prefix=".prompt-", suffix=".tmp", dir=voice_dir)
        os.close(fd)
        try:
            import torch
            torch.save(payload, temporary_path)
            os.replace(temporary_path, os.path.join(voice_dir, "prompt.pt"))
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)

    def load_prompt(self, key):
        voice_dir = os.path.join(self.base_dir, key)
        prompt_path = os.path.join(voice_dir, "prompt.pt")
        if not os.path.isfile(prompt_path):
            raise KeyError(f"Baked prompt for voice '{key}' not found")
        return prompt_path

    def update_voice_meta(self, key, **updates):
        meta = self.load_voice(key)
        meta.update(updates)
        self._save_meta(os.path.join(self.base_dir, key), meta)
        return meta

    def update_voice(self, key, ref_text=None, ref_audio_path=None):
        meta = self.load_voice(key)
        voice_dir = os.path.join(self.base_dir, key)
        if ref_audio_path:
            extension = os.path.splitext(ref_audio_path)[1]
            destination = os.path.join(voice_dir, f"ref_audio{extension}")
            temporary = destination + ".tmp"
            shutil.copy2(ref_audio_path, temporary)
            os.replace(temporary, destination)
            previous = meta.get("ref_audio")
            if previous and os.path.abspath(previous) != os.path.abspath(destination) and os.path.isfile(previous):
                os.unlink(previous)
            meta["ref_audio"] = destination
        if ref_text is not None:
            meta["ref_text"] = ref_text
        meta["is_baked"] = False
        meta["baked_model"] = None
        meta.pop("baked_model_size", None)
        prompt_path = os.path.join(voice_dir, "prompt.pt")
        if os.path.isfile(prompt_path):
            os.unlink(prompt_path)
        self._save_meta(voice_dir, meta)
        return meta

    def delete_voice(self, key):
        meta = self.load_voice(key)
        shutil.rmtree(os.path.join(self.base_dir, key))
        return meta

    @staticmethod
    def _save_meta(voice_dir, meta):
        fd, temporary_path = tempfile.mkstemp(prefix=".meta-", suffix=".tmp", dir=voice_dir)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(meta, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temporary_path, os.path.join(voice_dir, "meta.json"))
        finally:
            if os.path.exists(temporary_path):
                os.unlink(temporary_path)

    def list_voices(self):
        return [d for d in os.listdir(self.base_dir) if os.path.isdir(os.path.join(self.base_dir, d))]

    def list_voice_details(self):
        voices = []
        for key in self.list_voices():
            try:
                meta = self.load_voice(key)
            except (KeyError, json.JSONDecodeError):
                continue
            voices.append({
                "key": key,
                "name": meta.get("name", key),
                "ref_text": meta.get("ref_text", ""),
                "is_baked": bool(meta.get("is_baked", False)),
                "baked_model": meta.get("baked_model"),
            })
        return voices
