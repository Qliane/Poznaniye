@echo off
setlocal
pushd "%~dp0"

if not defined QWEN_TTS_PYTHON set "QWEN_TTS_PYTHON=D:\Apps\anaconda\envs\qwen3-tts\python.exe"
if not exist "%QWEN_TTS_PYTHON%" (
  echo Python environment not found: "%QWEN_TTS_PYTHON%"
  echo Set QWEN_TTS_PYTHON to the qwen3-tts environment's python.exe.
  popd
  exit /b 1
)

"%QWEN_TTS_PYTHON%" -m uvicorn api:app --host 0.0.0.0 --port 8200
set "EXIT_CODE=%ERRORLEVEL%"
popd
exit /b %EXIT_CODE%
