import os
import json
import shutil

class VoiceStore:
    def __init__(self, base_dir="voices"):
        self.base_dir = base_dir
        os.makedirs(base_dir, exist_ok=True)

    def save_voice(self, key, ref_audio_path, ref_text, x_vector_only_mode=False):
        voice_dir = os.path.join(self.base_dir, key)
        if os.path.exists(voice_dir):
            raise ValueError(f"Voice with key '{key}' already exists")
        os.makedirs(voice_dir)
        ext = os.path.splitext(ref_audio_path)[1]
        dest_audio = os.path.join(voice_dir, f"ref_audio{ext}")
        shutil.copy2(ref_audio_path, dest_audio)
        meta = {
            "key": key,
            "ref_audio": dest_audio,
            "ref_text": ref_text,
            "x_vector_only_mode": x_vector_only_mode
        }
        with open(os.path.join(voice_dir, "meta.json"), "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=2)
        return key

    def load_voice(self, key):
        voice_dir = os.path.join(self.base_dir, key)
        meta_path = os.path.join(voice_dir, "meta.json")
        if not os.path.exists(meta_path):
            raise KeyError(f"Voice '{key}' not found")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        return meta

    def list_voices(self):
        return [d for d in os.listdir(self.base_dir) if os.path.isdir(os.path.join(self.base_dir, d))]