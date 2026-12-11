from typing import Protocol # Для интерфейсов

class IModelProvider(Protocol):
  def getModel(self) -> str:
    return ""