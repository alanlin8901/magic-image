# MagicImage

Type prompts in a local browser page and generate images on your ComfyUI server, or on this Mac with mflux. The site listens only on `127.0.0.1`.

## Getting started

Use Node.js 20 or later. Replace the URL below with the ComfyUI address this computer can reach, and run it in the project folder.

```sh
COMFY_URL=http://192.168.1.10:8188 node server.mjs
```

Open <http://127.0.0.1:3000>, choose a checkpoint, enter a prompt and press **Generate**. The result appears on the right, and you can download the full image.

If ComfyUI is only reachable from the remote host itself, forward it over SSH. Run these two commands in two terminals, replacing `user@your-server` with your SSH login.

```sh
ssh -N -L 8188:127.0.0.1:8188 user@your-server
```

```sh
node server.mjs
```

Set `PORT=3001` to change the site's port. The built-in workflow works with SD 1.5 or SDXL models that CheckpointLoaderSimple can load directly. For SD 1.5, start with 512 × 512.

## Generating on Server5090 over SSH

Keep the terminal with the SSH forward open. This command uses the `Server5090` host from your SSH config and forwards local port 8188 to the remote ComfyUI.

```sh
ssh -N -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes -L 8188:127.0.0.1:8188 Server5090
```

With the forward open, start the site from the MagicImage folder in another terminal. Set `PORT=3001` to avoid other services that use 3000.

```sh
PORT=3001 COMFY_URL=http://127.0.0.1:8188 node server.mjs
```

In MagicImage's **Workflow** menu, switch between **Qwen-Image 2.1 · ComfyUI INT8** (30 steps) and **Qwen-Image 2.1 · ComfyUI Turbo INT8** (8 steps). Enter a prompt and press **Generate** to run it on the RTX 5090. Images are saved in Server5090's ComfyUI output folder, and you can preview and download them in MagicImage. Both workflows also work for batch generation. [Open MagicImage](http://127.0.0.1:3001)

With either workflow selected, you can set **Steps** (1–200) and **CFG** (0–100, default 1). Batch generation uses the page settings; an item's JSON can override them with `"overrides": { "base": { "steps": 20, "cfg": 3.5 } }`. Turbo's default 8 steps use the official sigma schedule. Other step counts are interpolated from that schedule, so results may differ. [ComfyUI's Qwen-Image 2.1 Turbo template](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_qwen_image_2_1_turbo_t2i.json)

## Model parameter profiles

When you choose a checkpoint, a **parameter profile** is applied based on its file name. You can also switch it by hand. Changes are stored per checkpoint in the browser and come back the next time you select it. **Reset to model defaults** returns to the profile values, and **Add this model's quality tags** adds the model's quality tags to the prefix.

| Profile | Matches | Default pipeline |
| --- | --- | --- |
| Nova Anime3D XL v6 | `NovaAnime3DILV6.safetensors` and other Nova Anime3D checkpoints | 768 × 1024, 25 steps Euler a, normal, CFG 4.5 |
| DreamShaper XL Lightning | File names with DreamShaper and Lightning | 1024 × 768, 4 steps DPM++ SDE Karras, CFG 2 |
| Pony Diffusion V6 XL | File names with pony, or `v6.safetensors` | 832 × 1216, CLIP −2, 25 steps Euler a Karras CFG 7 → hires fix 1.5× (15 steps, denoise 0.45) → face fix (0.3) → hand fix (0.45) → background removal |
| Illustrious-XL v2.0 | File names with illustrious | 832 × 1216, CLIP −2, 28 steps Euler a CFG 6 → hires fix 1.5× (0.4) → face fix (0.35) → hand fix (0.4); background removal off by default |
| Juggernaut XL | File names with juggernaut | 32 steps DPM++ 2M SDE Karras CFG 4.5; refining steps off by default |
| SDXL Base 1.0 | File names with sd_xl_base | 1024 × 1024, 30 steps Euler CFG 7 |
| Generic | Anything else | Basic pipeline |

The Pony profile matches the "Pony V6 fixed – face and hand fix" workflow in ComfyUI. Each step (hires fix, face fix, hand fix, background removal) can be turned on or off, with its own steps, CFG, sampler, scheduler, denoise, detection threshold, crop factor and extra prompt. The face and hand fixes need ComfyUI-Impact-Pack, ComfyUI-Impact-Subpack and a detection model in `models/ultralytics/bbox/`. Background removal needs a model in `models/background_removal/`. A step whose requirements are missing is turned off, and the page shows why.

## Qwen workflows and SDXL pose control

The **Workflow** menu on the single and batch pages supports these ComfyUI workflows. In batch generation an item's JSON can set `seed`, and images are filed under the chosen output folder.

| Workflow | Defaults | ComfyUI requirements |
| --- | --- | --- |
| Qwen-Image 2.1 · ComfyUI INT8 | 768 × 1024, 30 steps, CFG 1, Omni LoRA model 0.9 / CLIP 1.0 | `qwen_image_2.1_int8_convrot.safetensors`, `qwen3vl_8b_int8_convrot.safetensors`, `qwen_image_2.1_vae_bf16.safetensors`, `qwen_2.1_uncensored_omni_v0.1.safetensors`, and the `TextEncodeQwenImage21` and `QwenImage21Cache` nodes |
| Qwen-Image 2.1 · ComfyUI Turbo INT8 | 768 × 1024, 8 steps, CFG 1, Turbo sigma schedule | `qwen_image_2.1_turbo_int8_convrot.safetensors`, the same 2.1 text encoder and VAE, `TextEncodeQwenImage21`, `QwenImage21Cache`, and the advanced sampling nodes including `ManualSigmas` and `SamplerCustomAdvanced` |
| Qwen-Image 2.1 · ComfyUI BF16 (Omni LoRA) | 1024 × 1024, 25 steps, Euler / simple, CFG 3.5, LoRA model 0.9 / CLIP 1.0 | `qwen-image-2.1-step90000-bf16-comfy.safetensors`, `qwen3vl_8b_bf16.safetensors`, `qwen_image_2.1_vae_bf16.safetensors`, and `models/loras/qwen_2.1_uncensored_omni_v0.1.safetensors` |
| Qwen-Image 2.1 · Omni Turbo | 768 × 768, 8 steps | Qwen-Image 2.1 FP8, the Qwen3-VL 8B text encoder, the 2.1 VAE, the Omni Turbo LoRA, and the `TextEncodeQwenImage21` and `QwenImage21Cache` nodes |
| Qwen-Image 2512 · GGUF Lightning | 624 × 624, 4 steps | Qwen-Image 2512 Q4_K_M, the Qwen2.5-VL 7B GGUF text encoder, the Qwen Image VAE, the Lightning LoRA, and ComfyUI-GGUF |

The BF16 profile uses the settings of the imported workflow. Download the BF16 model (about 14.2 GB) and save it as `qwen-image-2.1-step90000-bf16-comfy.safetensors` in the 5090's `models/diffusion_models`. [ChatR Labs BF16 model](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-Quantized/blob/main/qwen-image-2.1-step90000-BF16/diffusion_pytorch_model.safetensors)

The standard INT8 and BF16 workflows share Omni LoRA v0.1. If you downloaded ChatR Labs' `chatrlabs-omni-lora-v0.1-bf16.safetensors`, save it in the 5090's `models/loras` under the name the workflow expects, `qwen_2.1_uncensored_omni_v0.1.safetensors`, then reconnect in MagicImage. [Omni LoRA v0.1 release page](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1)

With the Nova or Illustrious profile, **SDXL pose control** can turn on an installed `DynamicPose-Illustrious.safetensors`. With the SDXL profile, if ComfyUI has `control-lora-openposeXL2-rank256.safetensors`, the same section can upload a PNG with a drawn skeleton. Batch generation shares this skeleton image. Uploads are saved in ComfyUI's `input/MagicImage/poses`.

## Local mflux generation (Qwen-Image 2.1)

Choose **Qwen-Image 2.1 · mflux (local MLX)** in the **Workflow** menu to generate on this Mac with Apple MLX, without ComfyUI. It works even when ComfyUI is not running, on both the single and batch pages.

These default locations can be changed with environment variables:

| Item | Default | Environment variable |
| --- | --- | --- |
| mflux Python | `~/mflux/.venv/bin/python` | `MFLUX_PYTHON` |
| Models folder | `~/mflux/models/` (one mflux model per subfolder, with a `mflux_model.json` whose base model is qwen-image-2.1 or qwen-image-2.1-turbo) | `MFLUX_MODELS_DIR` |
| Output | `~/mflux/outputs/MagicImage/…` | `MFLUX_OUTPUT_DIR` |
| Idle time before the model unloads | 10 minutes; 0 never unloads | `MFLUX_IDLE_MINUTES` |

The first image loads the model. Later jobs reuse the same long-running process without reloading. The model (text encoder and transformer) takes about 18 GB of memory and unloads after the idle time. Close ComfyUI or let it unload its models while generating, so memory does not run out.

Parameters: size (width and height must be multiples of 16), steps, Guidance, Seed, step cache and tiled VAE decoding. The negative prompt is used for true CFG only when Guidance is above 1 and a negative prompt is set, which roughly doubles the time per step. At 1 the negative prompt is ignored. The default size is 1024 × 1024. **Quality preset** is 40 steps at Guidance 4; **Fast preview** is 16 steps, Guidance 1, step cache 0.25. With Guidance above 1, too few steps (such as 8) produce a dark grid pattern, so use 30 steps or more. On an M5, 512 × 512 at 40 steps and Guidance 4 takes about 1 minute 40 seconds; larger sizes take longer. Turbo models default to 8 steps at Guidance 1.

In batch generation, `width` / `height` in a JSON's `overrides` also apply to mflux, and `"mflux": { "steps": 30, "guidance": 3 }` overrides only the mflux parameters. Cancelling a running mflux job ends the long-running process, so the next job reloads the model.

## Batch generation (folder import)

Open <http://127.0.0.1:3000/batch> and press **Choose folder**. Each `.json` in the folder is one character or scene, each subfolder is a type, and `_shared.json` holds the shared prefix for its folder, applied to every item in that folder and its subfolders. An example is in `examples/elf-kingdom/`:

```text
elf-kingdom/
  _shared.json            shared by everything
  characters/_shared.json character portraits (portrait size, face and hand fix, background removal)
  characters/01-kael.json
  scenes/_shared.json     scenes (landscape size, no face fix, no background removal)
  events/_shared.json     story CGs (landscape size, face and hand fix)
```

Item file (only `positive` is required):

```json
{
  "name": "Kael",
  "positive": "1boy, short messy black hair, blue eyes, traveler cloak",
  "negative": "1girl, female",
  "count": 2,
  "seed": 12345,
  "variants": [
    { "name": "Portrait", "positive": "standing" },
    { "name": "Combat", "positive": "fighting stance, sword drawn" }
  ],
  "overrides": { "width": 1216, "height": 832 }
}
```

Each entry in `variants` is generated separately, and `count` is the number of images per variant. A file can also hold an array with several items.

Shared file `_shared.json`:

```json
{
  "label": "Character portraits",
  "positive": "solo, full body, white background",
  "negative": "multiple people, detailed background",
  "overrides": { "width": 832, "height": 1216, "background": { "enabled": true } }
}
```

The final prompt is joined in this order: global prefix (the model quality tags on the page) → each level of `_shared.json` → item → variant. Positive and negative are joined separately. `overrides` can set `width`, `height`, `batchSize`, `clip`, `base`, `hires`, `face`, `hand` and `background`, with the same field names as the page parameters, for example `"face": { "enabled": false, "denoise": 0.35 }`. Deeper levels take priority.

After loading, use the checkboxes to choose which types and items to generate, and expand an item to check its prompts. Jobs are queued in ComfyUI in order, a failed job can be retried on its own, and **Stop and cancel the rest** clears the jobs that have not run yet. Images are saved in ComfyUI's `output/MagicImage/<folder-name-time>/<type>/<name>_00001_.png`. The loaded content is kept in the browser, so choose the folder again after editing the JSON.

## Prefixes, saved prompts and translation

Positive and negative each have a prefix field that is joined with its prompt on submit. Expand **Saved prompts** to save and load all four fields. Saved prompts live in the current browser, so open the site with the same address and port.

**Translate to English now** fills the translation back into the fields so you can edit it. **Translate Chinese to English before generating** translates on submit and keeps the original text on screen. Translation runs locally with Helsinki-NLP/opus-mt-zh-en, uses `~/ComfyUI/venv/bin/python` by default, and stores the model in the project's `.cache/comfy-translation`. If the project has no cache yet, it also reuses the translation cache of a neighbouring aetheria-rpg project.

The first time, or when model files are missing, connect to the internet and run this in the project folder. After the download, translation works offline.

```sh
"$HOME/ComfyUI/venv/bin/python" scripts/translate.py --setup
```

Set `TRANSLATE_PYTHON` to choose the Python the server uses. If you set the model cache root with `TRANSLATE_HF_HOME` or `HF_HOME`, use the same setting when downloading the model and when starting the server.

Samplers and schedulers are read from the connected ComfyUI's KSampler options. With a custom workflow, add `NEGATIVE_INPUT=7.text` to enable the negative fields, replacing the node ID and field with your workflow's.

## Photo compose

Open [Photo Compose](http://127.0.0.1:3000/compose), choose a photo of a person, enter a scene prompt and press **Remove background and generate**. For example: "standing on a Tokyo street after rain, neon reflected on the road, night street photo". The scene can be described in Chinese or English.

ComfyUI first removes the background with BiRefNet, then Qwen Image Edit 2511 generates a new photo using the cut-out person as reference. The page previews and downloads the composed photo and the transparent PNG of the person. The model regenerates the person's details, so the face, clothes or pose may change.

The connected ComfyUI needs a background removal model, Qwen Image Edit 2511, the `qwen_2.5_vl_7b_fp8_scaled.safetensors` text encoder and `qwen_image_vae.safetensors`. GGUF Q4_K_M loads through ComfyUI-GGUF, with `ModelComputeDtype` set to BF16. A 4-step Lightning LoRA is used automatically if present. Uploads are saved in ComfyUI's `input/MagicImage/compose` and results in `output/MagicImage/compose`.

## Using an existing workflow

In ComfyUI, export a workflow that already generates images with **Export (API)**, and make sure it has a Save Image or Preview Image output node. Find the ID and string input of the prompt node in the JSON, for example `inputs.text` of node `6`, then start:

```sh
COMFY_URL=http://192.168.1.10:8188 WORKFLOW_FILE=./workflow_api.json PROMPT_INPUT=6.text node server.mjs
```

Custom mode uses the exported workflow's model, size and seed, and fills the prompt from the page into the chosen field. Use this mode to keep your own pipeline for FLUX or other models that need specific nodes.

[ComfyUI Server API docs](https://docs.comfy.org/development/comfyui-server/comms_routes)
