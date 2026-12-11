import model_providers


def getModel(model_name: str) -> model_providers.IModelProvider:
  
  if(model_name == "base"):
    return model_providers.BaseModelProvider()
  elif(model_name == "customVoice"):
    return model_providers.CustomVoiceModelProvider()
  else:
    raise AttributeError("Некорректное имя модели. Доступны только названия")