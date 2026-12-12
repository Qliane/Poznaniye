# Qwen TTS service

Конфигурация загружается при старте из `tts_config.json`. Поле `model_size` принимает `0.6B` или `1.7B`; `model_path` позволяет указать локальную копию вместо Hugging Face ID.

Создание голоса сохраняет образец и транскрипцию. Запекание доступно через `POST /voices/{key}/bake`: Qwen `VoiceClonePromptItem` сохраняется в `voices/<key>/prompt.pt`, а модель и размер фиксируются в `meta.json`. Синтез использует этот файл; незапечённые голоса не синтезируются автоматически. Для повторного запекания достаточно повторить запрос.

Примеры:

```powershell
.\run.bat
```

Сервер слушает `http://localhost:8200`.

```http
POST /voices/{key}/bake
POST /synthesize
GET /voices/status
```
