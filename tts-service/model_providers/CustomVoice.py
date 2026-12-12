import os

class CustomVoiceModelProvider:
  def __init__(self, model_size="1.7B", model_path=None):
    if model_size not in ("0.6B", "1.7B"):
      raise ValueError("Qwen TTS model_size must be '0.6B' or '1.7B'")
    self.model_size = model_size
    self.model_path = model_path

  def getModel(self) -> str:
    return (
      self.model_path
      or
      os.getenv("QWEN_TTS_CUSTOM_VOICE_MODEL")
      or os.getenv("qwen-tts-custom-voice")
      or f"Qwen/Qwen3-TTS-12Hz-{self.model_size}-CustomVoice"
    )
