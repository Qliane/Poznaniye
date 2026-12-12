# Познание

Локальное приложение для чатов, разбора учебных материалов и создания колод Anki с озвучкой.

## Компоненты

- `frontend/` — React + TypeScript + Vite.
- `backend/` — Express + TypeScript, PostgreSQL, LM Studio, WebSocket прогресс и экспорт `.apkg` через форк [Qliane/mdanki](https://github.com/Qliane/mdanki).
- `tts-service/` — Python/FastAPI + Qwen TTS.

## Настройка и запуск

1. Установить PostgreSQL и создать/иметь базу данных `postgres`. Backend сначала подключается пользователем `poznaniye` с паролем `1`, затем пробует `postgres` с паролем `1`. Настройки подключения можно переопределить переменными из `backend/.env.example`.
2. Форк Qliane/mdanki устанавливается как Git-зависимость backend. Он упаковывает медиа и сохраняет нативные Anki-теги `[sound:...]`.
3. Настроить LM Studio: запустить локальный OpenAI-совместимый сервер (по умолчанию `http://localhost:1234/v1`). Модель и адрес читаются из `backend/config.json` при старте backend.
4. Настроить `tts-service/tts_config.json`: выбрать `model_size` (`0.6B` или `1.7B`), устройство и при необходимости локальный `model_path`. Для загрузки модели из Hugging Face `model_path` можно оставить `null`.
5. Установить зависимости TTS в окружение с подходящей CUDA-версией PyTorch:
   ```powershell
   & 'D:\Apps\anaconda\envs\qwen3-tts\python.exe' -m pip install -r .\tts-service\requirements-server.txt
   & 'D:\Apps\anaconda\envs\qwen3-tts\python.exe' -m pip install -e .\tts-service\libs\QwenTTS
   ```
   Установка PyTorch зависит от CUDA/драйвера; используйте команду установки с официального сайта PyTorch.
6. В отдельных терминалах из каталога `code`:
   ```powershell
   cd tts-service
   .\run.bat
   ```
   Скрипт запускает TTS через `D:\Apps\anaconda\envs\qwen3-tts\python.exe`. Для другого окружения задайте `QWEN_TTS_PYTHON` перед запуском.
   ```powershell
   cd backend
   Copy-Item .env.example .env
   npm install
   npm run dev
   ```
   ```powershell
   cd frontend
   npm install
   npm run dev
   ```
7. Открыть `http://localhost:5173`. Схема PostgreSQL создаётся backend автоматически при первом запуске.

## Голоса

Добавьте аудиозапись и точную транскрипцию в разделе «Голоса», затем нажмите «Запечь». Qwen prompt сохраняется как `prompt.pt` рядом с метаданными голоса и повторно загружается после рестарта. Повторное запекание нужно при смене варианта/пути модели или исходного аудио/транскрипции.

## Обработка и Anki

Сообщения с весом `0` и прикреплённые к ним файлы исключаются из материалов колоды. Backend передаёт релевантные сообщения и текст из PDF/TXT/MD/HTML в LM Studio, озвучивает стороны карточек выбранным запечённым голосом и собирает `.apkg` с MDAnki. Поддерживаются PDF, TXT, MD и HTML-вложения до 40 МБ каждое.
