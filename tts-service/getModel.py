import model_providers


def getModel(
    model_name: str,
    model_size: str = "1.7B",
    model_path: str | None = None,
) -> model_providers.IModelProvider:
  
  if(model_name == "base"):
    return model_providers.BaseModelProvider(model_size, model_path)
  elif(model_name == "customVoice"):
    return model_providers.CustomVoiceModelProvider(model_size, model_path)
  else:
    raise AttributeError("Некорректное имя модели. Доступны только названия")
