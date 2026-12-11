import os

class BaseModelProvider:
  def getModel(self) -> str:
    return os.getenv('qwen-tts-base')