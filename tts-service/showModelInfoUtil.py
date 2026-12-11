from transformers import AutoConfig
from model_providers.Base import BaseModelProvider

modelProvider = BaseModelProvider()
modelPath = modelProvider.getModel()
config = AutoConfig.from_pretrained(modelPath)

print(config)