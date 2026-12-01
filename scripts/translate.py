"""Translate prompts locally with the Python environment already used by ComfyUI."""
import argparse
import json
import os
import re
import sys
from pathlib import Path

MODEL = "Helsinki-NLP/opus-mt-zh-en"
TOKENIZER_FILES = ("source.spm", "target.spm", "vocab.json")
HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]")
SEPARATORS = re.compile(r"(<[^>\n]+>|\bembedding:[^\s,，、;；()]+|:[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?=\s*\))|[()\[\]]|[,，、;；\n]+)")


def cache_home():
    project = Path(__file__).resolve().parents[1]
    local = project / ".cache" / "comfy-translation"
    legacy = project.parent / "aetheria-rpg" / ".cache" / "comfy-translation"
    if override := os.getenv("TRANSLATE_HF_HOME"):
        return Path(override).expanduser()
    # A running server from before this change can still pass the old default as HF_HOME.
    if (override := os.getenv("HF_HOME")) and (Path(override) != legacy or legacy.is_dir()):
        return Path(override).expanduser()
    return legacy if legacy.is_dir() and not local.is_dir() else local


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--setup", action="store_true")
    args = parser.parse_args()

    os.environ["HF_HOME"] = str(cache_home())
    if not args.setup:
        os.environ["HF_HUB_OFFLINE"] = "1"

    import torch
    from huggingface_hub import hf_hub_download
    from huggingface_hub.constants import HF_HUB_CACHE
    from huggingface_hub.utils import LocalEntryNotFoundError
    from transformers import MarianMTModel, MarianTokenizer

    options = {"local_files_only": not args.setup}
    setup_hint = f'請在專案目錄執行 `"{sys.executable}" scripts/translate.py --setup` 補齊模型。'
    if not args.setup:
        for filename in TOKENIZER_FILES:
            try:
                hf_hub_download(MODEL, filename, **options)
            except LocalEntryNotFoundError:
                sys.exit(f"翻譯模型快取缺少 {filename}（{HF_HUB_CACHE}）。{setup_hint}")
    tokenizer = MarianTokenizer.from_pretrained(MODEL, **options)
    try:
        model = MarianMTModel.from_pretrained(MODEL, **options).eval()
    except OSError as error:
        if args.setup:
            raise
        detail = str(error).partition("\n")[0]
        sys.exit(f"無法載入翻譯模型（{HF_HUB_CACHE}）。{setup_hint} {detail}")
    if args.setup:
        return

    prompts = json.load(sys.stdin)
    pieces = [SEPARATORS.split(prompt) for prompt in prompts]
    locations = [(i, j) for i, parts in enumerate(pieces) for j, part in enumerate(parts) if j % 2 == 0 and HAN.search(part)]
    if locations:
        inputs = tokenizer([pieces[i][j].strip() for i, j in locations], padding=True, return_tensors="pt")
        if inputs.input_ids.shape[1] > 480:
            raise ValueError("請將過長的提示詞用逗號或換行分段。")
        with torch.inference_mode():
            outputs = model.generate(**inputs, max_new_tokens=480, num_beams=3)
        for (i, j), value in zip(locations, tokenizer.batch_decode(outputs, skip_special_tokens=True)):
            original = pieces[i][j]
            start = original[:len(original) - len(original.lstrip())]
            end = original[len(original.rstrip()):]
            if j + 1 < len(pieces[i]) and pieces[i][j + 1].startswith(tuple(",，、;；:)]")):
                value = value.rstrip(".")
            pieces[i][j] = start + value + end
    print(json.dumps(["".join(parts).translate(str.maketrans({"，": ", ", "、": ", ", "；": "; "})) for parts in pieces]))


if __name__ == "__main__":
    main()
