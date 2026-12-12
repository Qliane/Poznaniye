import argparse
import soundfile as sf
from tts_engine import TTSEngine

def main():
    parser = argparse.ArgumentParser(description="Qwen-TTS CLI")
    subparsers = parser.add_subparsers(dest="command", required=True)

    # Общие аргументы модели
    model_parser = argparse.ArgumentParser(add_help=False)
    model_parser.add_argument("-m", "--model", type=str, default="base", help="Тип модели (base, customVoice)")
    model_parser.add_argument("-d", "--device", type=str, default="cuda:0", help="Устройство обработки")

    # Сохранение голоса
    save_parser = subparsers.add_parser("save-voice", parents=[model_parser], help="Сохранить голос")
    save_parser.add_argument("--key", required=True, help="Ключ голоса")
    save_parser.add_argument("--ref-audio", required=True, help="Путь к референсному аудио")
    save_parser.add_argument("--ref-text", required=True, help="Текст референсного аудио")
    save_parser.add_argument("--x-vector-only", action="store_true", help="Использовать только x-vector")

    bake_parser = subparsers.add_parser("bake-voice", parents=[model_parser], help="Запечь сохранённый голос")
    bake_parser.add_argument("--key", required=True, help="Ключ сохранённого голоса")

    # Синтез
    synth_parser = subparsers.add_parser("synthesize", parents=[model_parser], help="Синтезировать речь")
    synth_parser.add_argument("--key", required=True, help="Ключ голоса")
    synth_parser.add_argument("--text", required=True, help="Текст для озвучки (может содержать <break time=\"500\"/>)")
    synth_parser.add_argument("--output", required=True, help="Путь для сохранения WAV")
    synth_parser.add_argument("--language", default="Auto", help="Язык синтеза (по умолчанию Auto)")
    synth_parser.add_argument("--max-new-tokens", type=int, default=2048)
    synth_parser.add_argument("--do-sample", type=bool, default=True)
    synth_parser.add_argument("--top-k", type=int, default=10)
    synth_parser.add_argument("--top-p", type=float, default=0.8)
    synth_parser.add_argument("--temperature", type=float, default=0.5)
    synth_parser.add_argument("--repetition-penalty", type=float, default=2.0)
    synth_parser.add_argument("--subtalker-dosample", type=bool, default=True)
    synth_parser.add_argument("--subtalker-top-k", type=int, default=50)
    synth_parser.add_argument("--subtalker-top-p", type=float, default=1.0)
    synth_parser.add_argument("--subtalker-temperature", type=float, default=0.9)

    # Информация о модели
    info_parser = subparsers.add_parser("info", parents=[model_parser], help="Информация о модели")

    args = parser.parse_args()

    if args.command == "info":
        from getModel import getModel
        from pprint import pprint
        from libs.QwenTTS.qwen_tts import Qwen3TTSModel
        import torch
        model_provider = getModel(args.model)
        model_path = model_provider.getModel()
        model = Qwen3TTSModel.from_pretrained(
            model_path,
            trust_remote_code=True,
            device_map=args.device,
            dtype=torch.bfloat16,
            attn_implementation="flash_attention_2",
        )
        pprint(model.model.config.to_dict())
        return

    engine = TTSEngine(model_name=args.model, device=args.device)

    if args.command == "save-voice":
        engine.voice_store.save_voice(
            key=args.key,
            ref_audio_path=args.ref_audio,
            ref_text=args.ref_text,
            x_vector_only_mode=args.x_vector_only
        )
        print(f"Голос '{args.key}' сохранён.")
    elif args.command == "bake-voice":
        result = engine.bake_voice(args.key)
        print(f"Голос '{args.key}' запечён для модели {result['model_size']}.")
    elif args.command == "synthesize":
        gen_kwargs = dict(
            max_new_tokens=args.max_new_tokens,
            do_sample=args.do_sample,
            top_k=args.top_k,
            top_p=args.top_p,
            temperature=args.temperature,
            repetition_penalty=args.repetition_penalty,
            subtalker_dosample=args.subtalker_dosample,
            subtalker_top_k=args.subtalker_top_k,
            subtalker_top_p=args.subtalker_top_p,
            subtalker_temperature=args.subtalker_temperature,
        )
        audio, sr = engine.synthesize(args.text, args.key, language=args.language, **gen_kwargs)
        sf.write(args.output, audio, sr)
        print(f"Аудио сохранено в {args.output}")

if __name__ == "__main__":
    main()
