import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from voice_store import VoiceStore


class VoiceStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.store = VoiceStore(self.temp_dir.name)
        self.audio_path = os.path.join(self.temp_dir.name, "sample.wav")
        with open(self.audio_path, "wb") as audio:
            audio.write(b"wav-data")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_saved_voice_is_unbaked_until_explicitly_baked(self):
        self.store.save_voice("speaker_1", self.audio_path, "Hello there")

        meta = self.store.load_voice("speaker_1")
        self.assertFalse(meta["is_baked"])
        self.assertIsNone(meta["baked_model"])
        self.assertEqual(meta["ref_text"], "Hello there")
        self.assertTrue(os.path.isfile(meta["ref_audio"]))

    def test_voice_key_cannot_escape_voice_directory(self):
        with self.assertRaises(ValueError):
            self.store.save_voice("../outside", self.audio_path, "sample")

        with self.assertRaises(KeyError):
            self.store.load_voice("../outside")

    def test_saved_prompt_and_bake_metadata_survive_store_reload(self):
        self.store.save_voice("speaker_1", self.audio_path, "Hello there")

        fake_torch = types.SimpleNamespace(
            save=self._write_fake_prompt
        )
        with patch.dict(sys.modules, {"torch": fake_torch}):
            self.store.save_prompt("speaker_1", {"format_version": 1})
        self.store.update_voice_meta(
            "speaker_1",
            is_baked=True,
            baked_model="Qwen/Qwen3-TTS-12Hz-0.6B-Base",
            baked_model_size="0.6B",
        )

        restarted_store = VoiceStore(self.temp_dir.name)
        prompt_path = restarted_store.load_prompt("speaker_1")
        with open(prompt_path, "rb") as prompt_file:
            self.assertEqual(prompt_file.read(), b"serialized-prompt")
        self.assertTrue(restarted_store.load_voice("speaker_1")["is_baked"])
        self.assertEqual(
            restarted_store.list_voice_details()[0]["baked_model"],
            "Qwen/Qwen3-TTS-12Hz-0.6B-Base",
        )

    def test_editing_voice_invalidates_persisted_prompt(self):
        self.store.save_voice("speaker_1", self.audio_path, "Hello there")
        with patch.dict(sys.modules, {"torch": types.SimpleNamespace(save=self._write_fake_prompt)}):
            self.store.save_prompt("speaker_1", {"format_version": 1})
        self.store.update_voice_meta("speaker_1", is_baked=True, baked_model="model-id")

        self.store.update_voice("speaker_1", ref_text="Good morning")

        meta = self.store.load_voice("speaker_1")
        self.assertEqual(meta["ref_text"], "Good morning")
        self.assertFalse(meta["is_baked"])
        self.assertIsNone(meta["baked_model"])
        with self.assertRaises(KeyError):
            self.store.load_prompt("speaker_1")

    def test_replacing_sample_moves_audio_and_removes_old_reference(self):
        self.store.save_voice("speaker_1", self.audio_path, "Hello there")
        replacement = os.path.join(self.temp_dir.name, "replacement.mp3")
        with open(replacement, "wb") as audio:
            audio.write(b"mp3-data")

        updated = self.store.update_voice("speaker_1", ref_text="Good morning", ref_audio_path=replacement)

        self.assertTrue(os.path.isfile(updated["ref_audio"]))
        self.assertTrue(updated["ref_audio"].endswith("ref_audio.mp3"))
        self.assertFalse(os.path.exists(os.path.join(self.temp_dir.name, "speaker_1", "ref_audio.wav")))
        self.assertEqual(updated["ref_text"], "Good morning")

    def test_delete_voice_removes_its_storage_directory(self):
        self.store.save_voice("speaker_1", self.audio_path, "Hello there")

        self.store.delete_voice("speaker_1")

        with self.assertRaises(KeyError):
            self.store.load_voice("speaker_1")

    @staticmethod
    def _write_fake_prompt(payload, path):
        with open(path, "wb") as prompt_file:
            prompt_file.write(b"serialized-prompt")


if __name__ == "__main__":
    unittest.main()
