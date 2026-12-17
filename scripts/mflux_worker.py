"""Keep one mflux Qwen-Image 2.1 model loaded and generate images for MagicImage.

Requests arrive as JSON lines on stdin. Replies go out as JSON lines on the original stdout,
while everything mflux prints (including its tqdm progress bar) goes to stderr.
"""
import json
import os
import sys
import traceback

protocol = os.fdopen(os.dup(1), "w", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr


def send(**message):
    protocol.write(json.dumps(message, ensure_ascii=False) + "\n")


def main():
    import mlx.core as mx
    from mflux.callbacks.callback_manager import CallbackManager
    from mflux.models.common.resolution.config_resolution import ConfigResolution
    from mflux.models.qwen21.cli.qwen21_generate import DEFAULT_MODEL, FAMILY_MODELS, build_parser
    from mflux.models.qwen21.model.qwen21_scheduler import Qwen21TurboScheduler
    from mflux.models.qwen21.variants.txt2img.qwen_image_21 import QwenImage21
    from mflux.utils.exceptions import StopImageGenerationException

    argv = ["--prompt", "placeholder", "--model", os.environ["MFLUX_MODEL_PATH"], "--base-model", os.environ.get("MFLUX_BASE_MODEL", DEFAULT_MODEL)]
    if os.environ.get("MFLUX_VAE_TILING") == "1":
        argv.append("--vae-tiling")
    parser = build_parser()
    sys.argv = ["mflux-generate-qwen-2.1", *argv]  # mflux's parser reads sys.argv itself
    args = parser.parse_args()
    model_config = ConfigResolution.resolve_restricted(
        args.model, DEFAULT_MODEL, model_path=args.model_path, base_model=args.base_model, extra_keys=FAMILY_MODELS,
    )
    Qwen21TurboScheduler.check_args(parser, args, model_config)
    model = QwenImage21(quantize=args.quantize, model_path=args.model_path, model_config=model_config)
    # Not CallbackManager.register_callbacks: its MemorySaver deletes the text encoder after the
    # first prompt, which suits a one-shot CLI run but not a worker that serves many prompts.
    if hasattr(CallbackManager, "_apply_vae_tiling"):
        CallbackManager._apply_vae_tiling(args, model)
    limit = os.environ.get("MFLUX_CACHE_LIMIT_GB")
    if limit:
        mx.set_cache_limit(int(float(limit) * 1000**3))
    send(event="ready")

    for line in sys.stdin:
        if not line.strip():
            continue
        request = json.loads(line)
        job = request["id"]
        try:
            send(event="start", id=job)
            image = model.generate_image(
                seed=request["seed"],
                prompt=request["prompt"],
                negative_prompt=request.get("negative") or None,
                width=request["width"],
                height=request["height"],
                guidance=request["guidance"],
                num_inference_steps=request["steps"],
                scheduler=args.scheduler,
                step_cache_ratio=request.get("stepCache"),
            )
            os.makedirs(os.path.dirname(request["output"]), exist_ok=True)
            image.save(path=request["output"], export_json_metadata=False)
            del image
            mx.clear_cache()
            send(event="done", id=job, output=request["output"])
        except StopImageGenerationException as error:
            send(event="error", id=job, message=str(error))
        except Exception as error:  # noqa: BLE001 - report any failure for this job and keep serving
            traceback.print_exc()
            send(event="error", id=job, message=f"{type(error).__name__}: {error}")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001
        traceback.print_exc()
        send(event="fatal", message=f"{type(error).__name__}: {error}")
        sys.exit(1)
