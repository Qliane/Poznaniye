import os

class CustomVoiceModelProvider:
  def getModel(self) -> str:
    return os.getenv('qwen-tts-custom-voice')