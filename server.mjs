import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const base = new URL(process.env.COMFY_URL || 'http://127.0.0.1:8188');
if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
  throw new Error('COMFY_URL 必須是 HTTP 或 HTTPS 網址，且不能包含帳密、查詢參數或片段。');
}
const port = Number(process.env.PORT || 3000);
const workflow = process.env.WORKFLOW_FILE
  ? JSON.parse(await readFile(process.env.WORKFLOW_FILE, 'utf8'))
  : null;
const promptInput = process.env.PROMPT_INPUT || '6.text';
const [promptNode, promptField] = promptInput.split('.');
if (workflow && (!workflow[promptNode]?.class_type || typeof workflow[promptNode]?.inputs?.[promptField] !== 'string')) {
  throw new Error('請使用 API 格式工作流，並設定 PROMPT_INPUT 指向提示詞欄位，例如 6.text。');
}

const negativeInput = process.env.NEGATIVE_INPUT;
const [negativeNode, negativeField] = (negativeInput || '').split('.');
if (workflow && negativeInput && typeof workflow[negativeNode]?.inputs?.[negativeField] !== 'string') {
  throw new Error('NEGATIVE_INPUT 必須指向自訂工作流中的負面提示詞欄位，例如 7.text。');
}

const translationPython = process.env.TRANSLATE_PYTHON || `${homedir()}/ComfyUI/venv/bin/python`;

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/batch', ['batch.html', 'text/html']],
  ['/compose', ['compose.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/batch.js', ['batch.js', 'text/javascript']],
  ['/compose.js', ['compose.js', 'text/javascript']],
  ['/common.js', ['common.js', 'text/javascript']],
  ['/params.js', ['params.js', 'text/javascript']],
  ['/profiles.js', ['profiles.js', 'text/javascript']],
  ['/sources.js', ['sources.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function comfy(path, options = {}) {
  let response;
  try {
    response = await fetch(base.href.replace(/\/$/, '') + path, {
      ...options, signal: AbortSignal.timeout(20000), redirect: 'error',
    });
  } catch {
    throw new RequestError('無法連線至 ComfyUI，請確認 COMFY_URL 與伺服器連線。', 502);
  }
  return response;
}

async function comfyJson(path, options) {
  const response = await comfy(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const details = Object.values(data?.node_errors || {})
      .flatMap(node => node.errors || [])
      .map(error => error.details || error.message).filter(Boolean);
    throw new RequestError(details.join(' · ') || data?.error?.message || `ComfyUI 回傳 HTTP ${response.status}。`, 502);
  }
  return data;
}

async function requestBytes(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new RequestError('請求內容過長。', 413);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new RequestError('請求內容過長。', 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError('請使用 JSON 傳送資料。', 415);
  }
  const bytes = await requestBytes(req, 1024 * 1024);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new RequestError('無法讀取 JSON。');
  }
}

async function compositionInput(req) {
  const type = req.headers['content-type'] || '';
  if (!/^multipart\/form-data;/i.test(type)) throw new RequestError('請上傳一張人物照片。', 415);
  const bytes = await requestBytes(req, 12 * 1024 * 1024);
  let form;
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData();
  } catch {
    throw new RequestError('無法讀取上傳的照片。');
  }
  const prompt = text(form.get('prompt'), '場景提示詞', 4000).trim();
  const image = form.get('image');
  if (image?.type !== 'image/png') throw new RequestError('請從合成頁面選擇人物照片。', 415);
  const png = Buffer.from(await image.arrayBuffer());
  if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new RequestError('無法辨識人物照片。');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (Math.min(width, height) < 32 || Math.max(width, height) > 1600) {
    throw new RequestError('上傳照片的寬高必須介於 32 和 1600 像素。');
  }
  return { image, prompt, width, height };
}

function translate(prompts) {
  if (!prompts.some(text => /\p{Script=Han}/u.test(text))) return Promise.resolve(prompts);
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL('./scripts/translate.py', import.meta.url));
    const child = execFile(translationPython, [script], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' },
    }, (error, stdout, stderr) => {
      if (error) {
        if (error.code === 'ENOENT') {
          return reject(new RequestError(`找不到翻譯用的 Python（${translationPython}）。請用 TRANSLATE_PYTHON 指定路徑。`, 502));
        }
        const detail = stderr.trim().split('\n').at(-1) || error.message;
        return reject(new RequestError(`本機翻譯失敗。${detail}`, 502));
      }
      try {
        const translated = JSON.parse(stdout);
        if (!Array.isArray(translated) || translated.length !== prompts.length ||
            !translated.every(text => typeof text === 'string')) throw new Error();
        resolve(translated);
      } catch {
        reject(new RequestError('本機翻譯器回傳了無法讀取的結果。', 502));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(prompts));
  });
}

function node(class_type, inputs) {
  return { class_type, inputs };
}

function numberSetting(value, fallback, min, max, label, integer = true) {
  const number = value ?? fallback;
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    throw new RequestError(`${label} 必須介於 ${min} 和 ${max} 之間${integer ? '，且為整數' : ''}。`);
  }
  return number;
}

function text(value, label, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new RequestError(`請選擇有效的${label}。`);
  return value;
}

function section(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function samplerSettings(source, defaults, label, minDenoise = 0) {
  const input = section(source);
  return {
    steps: numberSetting(input.steps, defaults.steps, 1, 10000, `${label}步數`),
    cfg: numberSetting(input.cfg, defaults.cfg, 0, 100, `${label} CFG`, false),
    sampler_name: text(input.sampler ?? defaults.sampler, `${label}採樣器`, 128),
    scheduler: text(input.scheduler ?? defaults.scheduler, `${label}排程器`, 128),
    denoise: numberSetting(input.denoise, defaults.denoise, minDenoise, 1, `${label}去噪強度`, false),
  };
}

const detailerDefaults = {
  face: { steps: 20, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.3, guideSize: 512, maxSize: 1024,
    bboxThreshold: 0.5, bboxDilation: 10, cropFactor: 3, feather: 5, cycle: 1 },
  hand: { steps: 20, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.45, guideSize: 512, maxSize: 1024,
    bboxThreshold: 0.4, bboxDilation: 10, cropFactor: 2.5, feather: 5, cycle: 1 },
};

function detailer(source, key, label, image, seed, clip) {
  const input = section(source);
  const defaults = detailerDefaults[key];
  const extra = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (extra.length > 4000) throw new RequestError(`${label}附加提示詞最多 4000 字。`);
  return node('FaceDetailer', {
    image, model: ['1', 0], clip, vae: ['1', 2],
    guide_size: numberSetting(input.guideSize, defaults.guideSize, 64, 4096, `${label} Guide size`, false),
    guide_size_for: true,
    max_size: numberSetting(input.maxSize, defaults.maxSize, 64, 4096, `${label} Max size`, false),
    seed, ...samplerSettings(input, defaults, label, 0.0001),
    positive: ['2', 0], negative: ['3', 0],
    feather: numberSetting(input.feather, defaults.feather, 0, 100, `${label}羽化`),
    noise_mask: true, force_inpaint: true,
    bbox_threshold: numberSetting(input.bboxThreshold, defaults.bboxThreshold, 0, 1, `${label}偵測門檻`, false),
    bbox_dilation: numberSetting(input.bboxDilation, defaults.bboxDilation, -512, 512, `${label}遮罩擴張`),
    bbox_crop_factor: numberSetting(input.cropFactor, defaults.cropFactor, 1, 10, `${label}裁切倍率`, false),
    sam_detection_hint: 'center-1', sam_dilation: 0, sam_threshold: 0.93, sam_bbox_expansion: 0,
    sam_mask_hint_threshold: 0.7, sam_mask_hint_use_negative: 'False', drop_size: 10,
    bbox_detector: [key === 'face' ? '15' : '16', 0],
    wildcard: extra && !extra.startsWith('[') ? `[CONCAT]${extra}` : extra,
    cycle: numberSetting(input.cycle, defaults.cycle, 1, 10, `${label}重複次數`),
    inpaint_model: false, noise_mask_feather: 20, tiled_encode: false, tiled_decode: false,
  });
}

function buildGraph(input, prompt) {
  if (workflow) {
    const graph = structuredClone(workflow);
    graph[promptNode].inputs[promptField] = prompt;
    if (negativeInput && typeof input.negative === 'string') graph[negativeNode].inputs[negativeField] = input.negative;
    return graph;
  }
  if (typeof input.model !== 'string' || !input.model.trim()) throw new RequestError('請選擇 checkpoint。');
  const width = numberSetting(input.width, 1024, 256, 2048, '寬度');
  const height = numberSetting(input.height, 1024, 256, 2048, '高度');
  if (width % 8 || height % 8) throw new RequestError('圖片寬度和高度必須是 8 的倍數。');
  const batchSize = numberSetting(input.batchSize, 1, 1, 64, '每次張數');
  const clip = numberSetting(input.clip, 0, -24, 0, 'CLIP 最後一層');
  const seed = numberSetting(input.seed, randomInt(2 ** 32), 0, Number.MAX_SAFE_INTEGER, 'Seed');
  const base = samplerSettings(input.base, { steps: 25, cfg: 7, sampler: 'euler', scheduler: 'normal', denoise: 1 }, '第一階段');
  const clipOutput = clip ? ['12', 0] : ['1', 1];
  const graph = {
    1: node('CheckpointLoaderSimple', { ckpt_name: input.model }),
    2: node('CLIPTextEncode', { text: prompt, clip: clipOutput }),
    3: node('CLIPTextEncode', { text: typeof input.negative === 'string' ? input.negative : '', clip: clipOutput }),
    4: node('EmptyLatentImage', { width, height, batch_size: batchSize }),
    5: node('KSampler', { seed, ...base, model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0] }),
  };
  if (clip) graph[12] = node('CLIPSetLastLayer', { clip: ['1', 1], stop_at_clip_layer: clip });
  let latent = ['5', 0];
  const hires = section(input.hires);
  if (hires.enabled === true) {
    const scale = numberSetting(hires.scale, 1.5, 1, 4, 'Hires Fix 放大倍率', false);
    if (width * scale > 4096 || height * scale > 4096) throw new RequestError('Hires Fix 放大後的邊長不能超過 4096。');
    graph[13] = node('LatentUpscaleBy', { samples: latent, upscale_method: text(hires.method ?? 'nearest-exact', '放大方式', 64), scale_by: scale });
    graph[14] = node('KSampler', {
      seed, ...samplerSettings(hires, { steps: 15, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.45 }, 'Hires Fix '),
      model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['13', 0],
    });
    latent = ['14', 0];
  }
  graph[6] = node('VAEDecode', { samples: latent, vae: ['1', 2] });
  let image = ['6', 0];
  for (const [key, id, detectorId, label] of [['face', 17, 15, '修臉'], ['hand', 18, 16, '修手']]) {
    const stage = section(input[key]);
    if (stage.enabled !== true) continue;
    graph[detectorId] = node('UltralyticsDetectorProvider', { model_name: text(stage.detector, `${label}偵測模型`) });
    graph[id] = detailer(stage, key, label, image, seed, clipOutput);
    image = [String(id), 0];
  }
  const background = section(input.background);
  if (background.enabled === true) {
    graph[8] = node('LoadBackgroundRemovalModel', { bg_removal_name: text(background.model, '去背模型') });
    graph[9] = node('RemoveBackground', { bg_removal_model: ['8', 0], image });
    graph[10] = node('InvertMask', { mask: ['9', 0] });
    graph[11] = node('JoinImageWithAlpha', { image, alpha: ['10', 0] });
    image = ['11', 0];
  }
  const prefix = input.filenamePrefix ?? 'MagicImage';
  if (typeof prefix !== 'string' || !/^[\p{L}\p{N}_-]+(\/[\p{L}\p{N}_-]+){0,3}$/u.test(prefix) || prefix.length > 120) {
    throw new RequestError('輸出資料夾名稱只能使用文字、數字、底線和連字號。');
  }
  graph[7] = node('SaveImage', { filename_prefix: prefix, images: image });
  return graph;
}

function comboOptions(info, nodeName, inputName) {
  const [type, config] = info?.[nodeName]?.input?.required?.[inputName] || [];
  return Array.isArray(type) ? type : Array.isArray(config?.options) ? config.options : [];
}

async function optionalInfo(name) {
  try {
    const info = await comfyJson(`/object_info/${name}`);
    return info?.[name] ? info : null;
  } catch {
    return null;
  }
}

async function compositionModels() {
  const [gguf, native, clip, vae, lora, background, remove, edit, precision] = await Promise.all([
    optionalInfo('UnetLoaderGGUF'),
    optionalInfo('UNETLoader'),
    comfyJson('/object_info/CLIPLoader'),
    comfyJson('/object_info/VAELoader'),
    optionalInfo('LoraLoaderModelOnly'),
    optionalInfo('LoadBackgroundRemovalModel'),
    optionalInfo('RemoveBackground'),
    optionalInfo('TextEncodeQwenImageEditPlus'),
    optionalInfo('ModelComputeDtype'),
  ]);
  const ggufFile = comboOptions(gguf, 'UnetLoaderGGUF', 'unet_name').find(name =>
    /^qwen[-_]image[-_]edit[-_]2511[-_]q4_k_m\.gguf$/i.test(name.split(/[\\/]/).at(-1)));
  const ggufName = precision ? ggufFile : undefined;
  const nativeName = comboOptions(native, 'UNETLoader', 'unet_name').find(name =>
    /^qwen[-_]image[-_]edit[-_]2511(?:[-_].+)?\.safetensors$/i.test(name.split(/[\\/]/).at(-1)));
  const clipName = comboOptions(clip, 'CLIPLoader', 'clip_name').find(name =>
    /(?:^|[\\/])qwen_2\.5_vl_7b_fp8_scaled\.safetensors$/i.test(name));
  const vaeName = comboOptions(vae, 'VAELoader', 'vae_name').find(name =>
    /(?:^|[\\/])qwen_image_vae\.safetensors$/i.test(name));
  const lightning = comboOptions(lora, 'LoraLoaderModelOnly', 'lora_name').find(name =>
    /(?:^|[\\/])qwen-image-edit-2511-lightning-4steps-v1\.0-bf16\.safetensors$/i.test(name));
  const backgroundModels = comboOptions(background, 'LoadBackgroundRemovalModel', 'bg_removal_name');
  const backgroundName = backgroundModels.find(name => /(?:^|[\\/])birefnet\.safetensors$/i.test(name)) ?? backgroundModels[0];
  const missing = [
    !backgroundName && 'BiRefNet 去背模型',
    !remove && 'RemoveBackground 節點',
    !edit && 'TextEncodeQwenImageEditPlus 節點',
    !(ggufName || nativeName) && (ggufFile ? 'ModelComputeDtype 節點' : 'Qwen Image Edit 2511（GGUF Q4_K_M 需要 ComfyUI-GGUF）'),
    !clipName && 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
    !vaeName && 'qwen_image_vae.safetensors',
  ].filter(Boolean);
  if (missing.length) throw new RequestError(`ComfyUI 找不到照片合成所需的項目：${missing.join('、')}。`, 503);
  return { ggufName, nativeName, clipName, vaeName, lightning, backgroundName };
}

function compositionGraph(filename, input, models) {
  const portrait = ['portrait', 0];
  const mask = ['foreground', 0];
  const reference = ['reference', 0];
  const vae = ['vae', 0];
  const conditioning = { clip: ['clip', 0], vae, image1: reference };
  const method = { reference_latents_method: 'index_timestep_zero' };
  const seed = randomInt(2 ** 32);
  const graph = {
    portrait: node('LoadImage', { image: filename }),
    removalModel: node('LoadBackgroundRemovalModel', { bg_removal_name: models.backgroundName }),
    foreground: node('RemoveBackground', { bg_removal_model: ['removalModel', 0], image: portrait }),
    matte: node('EmptyImage', { width: input.width, height: input.height, batch_size: 1, color: 0xffffff }),
    composite: node('ImageCompositeMasked', { destination: ['matte', 0], source: portrait, mask, x: 0, y: 0, resize_source: false }),
    reference: node('FluxKontextImageScale', { image: ['composite', 0] }),
    backgroundMask: node('InvertMask', { mask }),
    transparent: node('JoinImageWithAlpha', { image: portrait, alpha: ['backgroundMask', 0] }),
    cutout: node('PreviewImage', { images: ['transparent', 0] }),
    unet: models.ggufName
      ? node('UnetLoaderGGUF', { unet_name: models.ggufName })
      : node('UNETLoader', { unet_name: models.nativeName, weight_dtype: 'default' }),
    clip: node('CLIPLoader', { clip_name: models.clipName, type: 'qwen_image', device: 'default' }),
    vae: node('VAELoader', { vae_name: models.vaeName }),
    sampling: node('ModelSamplingAuraFlow', { model: [models.ggufName ? 'precision' : 'unet', 0], shift: 3.1 }),
    cfg: node('CFGNorm', { model: ['sampling', 0], strength: 1 }),
    positiveText: node('TextEncodeQwenImageEditPlus', {
      ...conditioning,
      prompt: `Create a new photograph featuring the person from Picture 1. Preserve their recognizable facial features. ${input.prompt}`,
    }),
    negativeText: node('TextEncodeQwenImageEditPlus', { ...conditioning, prompt: '' }),
    positive: node('FluxKontextMultiReferenceLatentMethod', { ...method, conditioning: ['positiveText', 0] }),
    negative: node('FluxKontextMultiReferenceLatentMethod', { ...method, conditioning: ['negativeText', 0] }),
    latent: node('VAEEncode', { pixels: reference, vae }),
    sample: node('KSampler', {
      model: [models.lightning ? 'lightning' : 'cfg', 0], positive: ['positive', 0], negative: ['negative', 0],
      latent_image: ['latent', 0], sampler_name: 'euler', scheduler: 'simple', denoise: 1, seed,
      steps: models.lightning ? 4 : 20, cfg: models.lightning ? 1 : 4,
    }),
    decode: node('VAEDecode', { samples: ['sample', 0], vae }),
    photo: node('SaveImage', { filename_prefix: 'MagicImage/compose/photo', images: ['decode', 0] }),
  };
  // The GGUF loader can select FP16, which overflows in Qwen Image's diffusion model.
  if (models.ggufName) graph.precision = node('ModelComputeDtype', { model: ['unet', 0], dtype: 'bf16' });
  if (models.lightning) graph.lightning = node('LoraLoaderModelOnly', { model: ['cfg', 0], lora_name: models.lightning, strength_model: 1 });
  return graph;
}

async function queueGraph(graph) {
  const result = await comfyJson('/prompt', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: graph }),
  });
  if (!result.prompt_id) throw new RequestError('ComfyUI 未回傳任務 ID。', 502);
  return result.prompt_id;
}

createServer(async (req, res) => {
  try {
    const origin = `http://127.0.0.1:${port}`;
    if (![new URL(origin).host, `localhost:${port}`].includes(req.headers.host) ||
        req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && ![origin, `http://localhost:${port}`].includes(req.headers.origin))) {
      throw new RequestError('請從本機 MagicImage 頁面開啟。', 403);
    }
    const url = new URL(req.url, origin);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const file = files.get(url.pathname);
    if (req.method === 'GET' && file) {
      const [name, type] = file;
      const content = await readFile(new URL(`./public/${name}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      return res.end(content);
    }
    if (req.method === 'GET' && url.pathname === '/api/config') {
      if (workflow) {
        await comfyJson('/system_stats');
        return json(res, { custom: true, negativeEnabled: Boolean(negativeInput) });
      }
      const [info, samplerInfo] = await Promise.all([
        comfyJson('/object_info/CheckpointLoaderSimple'),
        comfyJson('/object_info/KSampler'),
      ]);
      const [upscaleInfo, detectorInfo, detailerInfo, bgInfo, removeInfo, joinInfo] = await Promise.all(
        ['LatentUpscaleBy', 'UltralyticsDetectorProvider', 'FaceDetailer', 'LoadBackgroundRemovalModel', 'RemoveBackground', 'JoinImageWithAlpha']
          .map(optionalInfo),
      );
      const models = comboOptions(info, 'CheckpointLoaderSimple', 'ckpt_name');
      const inputs = samplerInfo.KSampler?.input?.required;
      const detectors = comboOptions(detectorInfo, 'UltralyticsDetectorProvider', 'model_name');
      const bgModels = comboOptions(bgInfo, 'LoadBackgroundRemovalModel', 'bg_removal_name');
      return json(res, {
        custom: false, negativeEnabled: true, models,
        samplers: comboOptions(samplerInfo, 'KSampler', 'sampler_name'),
        schedulers: comboOptions(samplerInfo, 'KSampler', 'scheduler'),
        upscaleMethods: comboOptions(upscaleInfo, 'LatentUpscaleBy', 'upscale_method'),
        detectors, bgModels,
        features: {
          hires: Boolean(upscaleInfo),
          detailer: Boolean(detectorInfo && detailerInfo && detectors.length),
          background: Boolean(bgInfo && removeInfo && joinInfo && bgModels.length),
        },
        limits: { steps: inputs?.steps?.[1], cfg: inputs?.cfg?.[1] },
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/translate') {
      const input = await body(req);
      const prompts = input?.prompts;
      if (!Array.isArray(prompts) || !prompts.length || prompts.length > 400 ||
          !prompts.every(text => typeof text === 'string' && text.length <= 4000)) {
        throw new RequestError('一次最多翻譯 400 段，每段最多 4000 字。');
      }
      return json(res, { prompts: await translate(prompts) });
    }
    if (req.method === 'GET' && url.pathname === '/api/compose/config') {
      const { ggufName, nativeName, backgroundName } = await compositionModels();
      return json(res, { model: ggufName || nativeName, background: backgroundName });
    }
    if (req.method === 'POST' && url.pathname === '/api/compose') {
      const input = await compositionInput(req);
      const models = await compositionModels();
      const subfolder = 'MagicImage/compose';
      const name = `${randomUUID()}.png`;
      const upload = new FormData();
      upload.set('type', 'input');
      upload.set('subfolder', subfolder);
      upload.set('image', input.image, name);
      const saved = await comfyJson('/upload/image', { method: 'POST', body: upload });
      if (saved.name !== name || saved.subfolder !== subfolder || saved.type !== 'input') {
        throw new RequestError('ComfyUI 未回傳正確的上傳照片位置。', 502);
      }
      return json(res, { id: await queueGraph(compositionGraph(`${subfolder}/${name}`, input, models)) });
    }
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      const input = await body(req);
      const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
      if (!prompt || prompt.length > 8002 || input.negative?.length > 8002) throw new RequestError('請輸入提示詞。每組前綴及正文合計最多 8002 字。');
      const graph = buildGraph(input, prompt);
      return json(res, { id: await queueGraph(graph), seed: workflow ? undefined : graph[5].inputs.seed });
    }
    if (req.method === 'POST' && url.pathname === '/api/cancel') {
      const ids = (await body(req))?.ids;
      if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(id => typeof id === 'string' && /^[\w-]+$/.test(id))) {
        throw new RequestError('取消的任務清單有誤。');
      }
      const queue = await comfyJson('/queue');
      const running = (queue.queue_running || []).map(item => item?.[1]);
      const pending = new Set((queue.queue_pending || []).map(item => item?.[1]));
      const remove = ids.filter(id => pending.has(id));
      if (remove.length) await comfy('/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: remove }) });
      if (running.some(id => ids.includes(id))) await comfy('/interrupt', { method: 'POST' });
      return json(res, { removed: remove.length, interrupted: running.some(id => ids.includes(id)) });
    }
    const job = /^\/api\/jobs\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'GET' && job) {
      const id = job[1];
      const history = (await comfyJson(`/history/${id}`))[id];
      if (!history) return json(res, { state: 'pending' });
      const failure = history.status?.messages?.find(([event]) => event === 'execution_error');
      if (history.status?.status_str === 'error' || failure) {
        return json(res, { state: 'failed', message: failure?.[1]?.exception_message || 'ComfyUI 執行失敗。' });
      }
      const images = Object.entries(history.outputs || {}).flatMap(([nodeId, output]) => (output.images || [])
        .filter(image => typeof image.filename === 'string')
        .map(({ filename, subfolder = '', type = 'output' }) => ({
          nodeId, filename, url: '/api/image?' + new URLSearchParams({ filename, subfolder, type }),
        })));
      return json(res, { state: 'done', images });
    }
    if (req.method === 'GET' && url.pathname === '/api/image') {
      const { filename, subfolder = '', type = 'output' } = Object.fromEntries(url.searchParams);
      if (!filename || !['output', 'temp'].includes(type)) throw new RequestError('圖片參數有誤。');
      const image = await comfy('/view?' + new URLSearchParams({ filename, subfolder, type }));
      const contentType = image.headers.get('content-type')?.split(';')[0];
      if (!image.ok || !image.body || !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(contentType)) {
        await image.body?.cancel();
        throw new RequestError('無法讀取 ComfyUI 產生的圖片。', 502);
      }
      res.writeHead(200, { 'Content-Type': contentType });
      return await pipeline(Readable.fromWeb(image.body), res);
    }
    throw new RequestError('找不到此頁面。', 404);
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!(error instanceof RequestError)) console.error(error);
    json(res, { message: error instanceof RequestError ? error.message : '本機服務發生錯誤。' }, error.status || 500);
  }
}).listen(port, '127.0.0.1', () => console.log(`MagicImage: http://127.0.0.1:${port}`));
