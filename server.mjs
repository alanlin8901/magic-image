import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomInt, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { buildImageWorkflow, imageWorkflows } from './image-workflows.mjs';
import * as mflux from './mflux.mjs';

const base = new URL(process.env.COMFY_URL || 'http://127.0.0.1:8188');
if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
  throw new Error('COMFY_URL must be an HTTP or HTTPS URL without credentials, a query string or a fragment.');
}
const port = Number(process.env.PORT || 3000);
const workflow = process.env.WORKFLOW_FILE
  ? JSON.parse(await readFile(process.env.WORKFLOW_FILE, 'utf8'))
  : null;
const promptInput = process.env.PROMPT_INPUT || '6.text';
const [promptNode, promptField] = promptInput.split('.');
if (workflow && (!workflow[promptNode]?.class_type || typeof workflow[promptNode]?.inputs?.[promptField] !== 'string')) {
  throw new Error('Use a workflow exported in API format, and point PROMPT_INPUT at its prompt field, for example 6.text.');
}

const negativeInput = process.env.NEGATIVE_INPUT;
const [negativeNode, negativeField] = (negativeInput || '').split('.');
if (workflow && negativeInput && typeof workflow[negativeNode]?.inputs?.[negativeField] !== 'string') {
  throw new Error('NEGATIVE_INPUT must point at the negative prompt field of the custom workflow, for example 7.text.');
}

const translationPython = process.env.TRANSLATE_PYTHON || `${homedir()}/ComfyUI/venv/bin/python`;
const dynamicPoseLora = 'DynamicPose-Illustrious.safetensors';
const openPoseModel = 'control-lora-openposeXL2-rank256.safetensors';
const poseSubfolder = 'MagicImage/poses';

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
    throw new RequestError('Cannot reach ComfyUI. Check COMFY_URL and the connection to the server.', 502);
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
    throw new RequestError(details.join(' · ') || data?.error?.message || `ComfyUI returned HTTP ${response.status}.`, 502);
  }
  return data;
}

async function requestBytes(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new RequestError('The request is too large.', 413);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      throw new RequestError('The request is too large.', 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError('Send the data as JSON.', 415);
  }
  const bytes = await requestBytes(req, 1024 * 1024);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new RequestError('Cannot read the JSON.');
  }
}

async function compositionInput(req) {
  const type = req.headers['content-type'] || '';
  if (!/^multipart\/form-data;/i.test(type)) throw new RequestError('Upload a photo of a person.', 415);
  const bytes = await requestBytes(req, 12 * 1024 * 1024);
  let form;
  try {
    form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData();
  } catch {
    throw new RequestError('Cannot read the uploaded photo.');
  }
  const prompt = text(form.get('prompt'), 'scene prompt', 4000).trim();
  const image = form.get('image');
  if (image?.type !== 'image/png') throw new RequestError('Choose the photo of a person on the Compose page.', 415);
  const { width, height } = pngSize(Buffer.from(await image.arrayBuffer()));
  return { image, prompt, width, height };
}

function pngSize(png) {
  if (png.length < 33 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new RequestError('This is not a valid PNG image.');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (Math.min(width, height) < 32 || Math.max(width, height) > 1600) {
    throw new RequestError('The uploaded image must be between 32 and 1600 pixels wide and high.');
  }
  return { width, height };
}

async function uploadImage(image, subfolder) {
  const name = `${randomUUID()}.png`;
  const upload = new FormData();
  upload.set('type', 'input');
  upload.set('subfolder', subfolder);
  upload.set('image', image, name);
  const saved = await comfyJson('/upload/image', { method: 'POST', body: upload });
  if (saved.name !== name || saved.subfolder !== subfolder || saved.type !== 'input') {
    throw new RequestError('ComfyUI did not return the expected location for the uploaded image.', 502);
  }
  return name;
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
          return reject(new RequestError(`Cannot find the Python used for translation (${translationPython}). Set its path with TRANSLATE_PYTHON.`, 502));
        }
        const detail = stderr.trim().split('\n').at(-1) || error.message;
        return reject(new RequestError(`Local translation failed. ${detail}`, 502));
      }
      try {
        const translated = JSON.parse(stdout);
        if (!Array.isArray(translated) || translated.length !== prompts.length ||
            !translated.every(text => typeof text === 'string')) throw new Error();
        resolve(translated);
      } catch {
        reject(new RequestError('The local translator returned a result that cannot be read.', 502));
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
    throw new RequestError(`${label} must be between ${min} and ${max}${integer ? ' and be a whole number' : ''}.`);
  }
  return number;
}

function text(value, label, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new RequestError(`Choose a valid value for ${label}.`);
  return value;
}

function section(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function samplerSettings(source, defaults, label, minDenoise = 0) {
  const input = section(source);
  return {
    steps: numberSetting(input.steps, defaults.steps, 1, 10000, `${label} steps`),
    cfg: numberSetting(input.cfg, defaults.cfg, 0, 100, `${label} CFG`, false),
    sampler_name: text(input.sampler ?? defaults.sampler, `${label} sampler`, 128),
    scheduler: text(input.scheduler ?? defaults.scheduler, `${label} scheduler`, 128),
    denoise: numberSetting(input.denoise, defaults.denoise, minDenoise, 1, `${label} denoise`, false),
  };
}

const detailerDefaults = {
  face: { steps: 20, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.3, guideSize: 512, maxSize: 1024,
    bboxThreshold: 0.5, bboxDilation: 10, cropFactor: 3, feather: 5, cycle: 1 },
  hand: { steps: 20, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.45, guideSize: 512, maxSize: 1024,
    bboxThreshold: 0.4, bboxDilation: 10, cropFactor: 2.5, feather: 5, cycle: 1 },
};

function detailer(source, key, label, image, seed, model, clip) {
  const input = section(source);
  const defaults = detailerDefaults[key];
  const extra = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (extra.length > 4000) throw new RequestError(`The ${label} extra prompt can be at most 4000 characters.`);
  return node('FaceDetailer', {
    image, model, clip, vae: ['1', 2],
    guide_size: numberSetting(input.guideSize, defaults.guideSize, 64, 4096, `${label} Guide size`, false),
    guide_size_for: true,
    max_size: numberSetting(input.maxSize, defaults.maxSize, 64, 4096, `${label} Max size`, false),
    seed, ...samplerSettings(input, defaults, label, 0.0001),
    positive: ['2', 0], negative: ['3', 0],
    feather: numberSetting(input.feather, defaults.feather, 0, 100, `${label} feather`),
    noise_mask: true, force_inpaint: true,
    bbox_threshold: numberSetting(input.bboxThreshold, defaults.bboxThreshold, 0, 1, `${label} detection threshold`, false),
    bbox_dilation: numberSetting(input.bboxDilation, defaults.bboxDilation, -512, 512, `${label} mask dilation`),
    bbox_crop_factor: numberSetting(input.cropFactor, defaults.cropFactor, 1, 10, `${label} crop factor`, false),
    sam_detection_hint: 'center-1', sam_dilation: 0, sam_threshold: 0.93, sam_bbox_expansion: 0,
    sam_mask_hint_threshold: 0.7, sam_mask_hint_use_negative: 'False', drop_size: 10,
    bbox_detector: [key === 'face' ? '15' : '16', 0],
    wildcard: extra && !extra.startsWith('[') ? `[CONCAT]${extra}` : extra,
    cycle: numberSetting(input.cycle, defaults.cycle, 1, 10, `${label} cycles`),
    inpaint_model: false, noise_mask_feather: 20, tiled_encode: false, tiled_decode: false,
  });
}

function outputPrefix(input) {
  const prefix = input.filenamePrefix ?? 'MagicImage';
  if (typeof prefix !== 'string' || !/^[\p{L}\p{N}_-]+(\/[\p{L}\p{N}_-]+){0,3}$/u.test(prefix) || prefix.length > 120) {
    throw new RequestError('The output folder name can only contain letters, numbers, underscores and hyphens.');
  }
  return prefix;
}

function checkpointGraph(input, { prompt, seed, prefix }) {
  if (typeof input.model !== 'string' || !input.model.trim()) throw new RequestError('Choose a checkpoint.');
  const width = numberSetting(input.width, 1024, 256, 2048, 'Width');
  const height = numberSetting(input.height, 1024, 256, 2048, 'Height');
  if (width % 8 || height % 8) throw new RequestError('Image width and height must be multiples of 8.');
  const batchSize = numberSetting(input.batchSize, 1, 1, 64, 'Images per run');
  const clip = numberSetting(input.clip, 0, -24, 0, 'CLIP last layer');
  const base = samplerSettings(input.base, { steps: 25, cfg: 7, sampler: 'euler', scheduler: 'normal', denoise: 1 }, 'First pass');
  const model = input.dynamicPose === true ? ['dynamicPose', 0] : ['1', 0];
  const clipSource = input.dynamicPose === true ? ['dynamicPose', 1] : ['1', 1];
  const clipOutput = clip ? ['12', 0] : clipSource;
  let positive = ['2', 0];
  let negative = ['3', 0];
  const graph = {
    1: node('CheckpointLoaderSimple', { ckpt_name: input.model }),
    2: node('CLIPTextEncode', { text: prompt, clip: clipOutput }),
    3: node('CLIPTextEncode', { text: typeof input.negative === 'string' ? input.negative : '', clip: clipOutput }),
    4: node('EmptyLatentImage', { width, height, batch_size: batchSize }),
  };
  if (input.dynamicPose === true) {
    graph.dynamicPose = node('LoraLoader', {
      model: ['1', 0], clip: ['1', 1], lora_name: dynamicPoseLora, strength_model: 1, strength_clip: 1,
    });
  }
  if (clip) graph[12] = node('CLIPSetLastLayer', { clip: clipSource, stop_at_clip_layer: clip });
  if (input.poseImage != null) {
    if (typeof input.poseImage !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.png$/.test(input.poseImage)) {
      throw new RequestError('Upload the OpenPose skeleton image through MagicImage.');
    }
    graph.poseImage = node('LoadImage', { image: `${poseSubfolder}/${input.poseImage}` });
    graph.poseModel = node('ControlNetLoader', { control_net_name: openPoseModel });
    graph.pose = node('ControlNetApplyAdvanced', {
      positive, negative, control_net: ['poseModel', 0], image: ['poseImage', 0],
      strength: 1, start_percent: 0, end_percent: 1, vae: ['1', 2],
    });
    positive = ['pose', 0];
    negative = ['pose', 1];
  }
  graph[5] = node('KSampler', { seed, ...base, model, positive, negative, latent_image: ['4', 0] });
  let latent = ['5', 0];
  const hires = section(input.hires);
  if (hires.enabled === true) {
    const scale = numberSetting(hires.scale, 1.5, 1, 4, 'Hires fix scale', false);
    if (width * scale > 4096 || height * scale > 4096) throw new RequestError('After the hires fix, each side must be 4096 pixels or less.');
    graph[13] = node('LatentUpscaleBy', { samples: latent, upscale_method: text(hires.method ?? 'nearest-exact', 'upscale method', 64), scale_by: scale });
    graph[14] = node('KSampler', {
      seed, ...samplerSettings(hires, { steps: 15, cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras', denoise: 0.45 }, 'Hires Fix '),
      model, positive, negative, latent_image: ['13', 0],
    });
    latent = ['14', 0];
  }
  graph[6] = node('VAEDecode', { samples: latent, vae: ['1', 2] });
  let image = ['6', 0];
  for (const [key, id, detectorId, label] of [['face', 17, 15, 'Face detailer'], ['hand', 18, 16, 'Hand detailer']]) {
    const stage = section(input[key]);
    if (stage.enabled !== true) continue;
    graph[detectorId] = node('UltralyticsDetectorProvider', { model_name: text(stage.detector, `${label} detection model`) });
    graph[id] = detailer(stage, key, label, image, seed, model, clipOutput);
    image = [String(id), 0];
  }
  const background = section(input.background);
  if (background.enabled === true) {
    graph[8] = node('LoadBackgroundRemovalModel', { bg_removal_name: text(background.model, 'background removal model') });
    graph[9] = node('RemoveBackground', { bg_removal_model: ['8', 0], image });
    graph[10] = node('InvertMask', { mask: ['9', 0] });
    graph[11] = node('JoinImageWithAlpha', { image, alpha: ['10', 0] });
    image = ['11', 0];
  }
  graph[7] = node('SaveImage', { filename_prefix: prefix, images: image });
  return graph;
}

const mfluxWorkflowId = 'mflux-qwen21';

function mfluxWorkflow() {
  const models = mflux.listModels();
  return {
    id: mfluxWorkflowId, engine: 'mflux',
    label: 'Qwen-Image 2.1 · mflux (local MLX)',
    description: 'Generates on this Mac with Apple MLX, without ComfyUI. The first image loads the model (about a minute); later images reuse it',
    missing: models.length ? [] : [mflux.missingReason()],
    models: models.map(({ id, label, turbo, defaults }) => ({ id, label, turbo, defaults })),
  };
}

function mfluxJob(input, prompt) {
  const models = mflux.listModels();
  const model = models.find(item => item.id === input.mfluxModel) ?? models[0];
  if (!model) throw new RequestError(mflux.missingReason(), 503);
  const width = numberSetting(input.width, 1024, 256, 2048, 'Width');
  const height = numberSetting(input.height, 1024, 256, 2048, 'Height');
  if (width % 16 || height % 16) throw new RequestError('Qwen-Image width and height must be multiples of 16.');
  const stepCache = input.stepCache ?? 0;
  if (!Number.isFinite(stepCache) || stepCache < 0 || stepCache >= 0.9) throw new RequestError('The step cache ratio must be between 0 and 0.9.');
  const seed = numberSetting(input.seed, randomInt(2 ** 32), 0, 2 ** 32 - 1, 'Seed');
  const job = {
    model: model.id, prompt, width, height, seed,
    negative: typeof input.negative === 'string' ? input.negative.trim() : '',
    steps: numberSetting(input.steps, model.defaults.steps, 1, 200, 'Steps'),
    guidance: numberSetting(input.guidance, model.defaults.guidance, 0, 20, 'Guidance', false),
    stepCache: stepCache > 0 ? stepCache : undefined,
    vaeTiling: input.vaeTiling === true,
    prefix: outputPrefix(input),
  };
  return { id: mflux.enqueue(job), seed };
}

function buildGraph(input, prompt) {
  if (workflow) {
    const graph = structuredClone(workflow);
    graph[promptNode].inputs[promptField] = prompt;
    if (negativeInput && typeof input.negative === 'string') graph[negativeNode].inputs[negativeField] = input.negative;
    return { graph };
  }
  const seed = numberSetting(input.seed, randomInt(2 ** 32), 0, Number.MAX_SAFE_INTEGER, 'Seed');
  const prefix = outputPrefix(input);
  const negative = typeof input.negative === 'string' ? input.negative : '';
  if (input.workflow == null || input.workflow === '') return { graph: checkpointGraph(input, { prompt, seed, prefix }), seed };
  const preset = imageWorkflows.get(input.workflow);
  if (!preset) throw new RequestError('Choose a valid workflow.');
  const { stepControl, cfgControl } = preset;
  const steps = stepControl
    ? numberSetting(input.steps, stepControl.default, stepControl.min, stepControl.max, 'Steps')
    : undefined;
  const cfg = cfgControl
    ? numberSetting(input.cfg, cfgControl.default, cfgControl.min, cfgControl.max, 'CFG', false)
    : undefined;
  return { graph: buildImageWorkflow(preset, { prompt, negative, seed, prefix, steps, cfg }), seed };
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

async function imageWorkflowOptions() {
  const nodes = new Set([...imageWorkflows.values()].flatMap(preset =>
    [...preset.requiredNodes, ...Object.keys(preset.modelInputs)]));
  const info = Object.fromEntries(await Promise.all([...nodes].map(async name => [name, await optionalInfo(name)])));
  return [...imageWorkflows].map(([id, preset]) => {
    const missing = preset.requiredNodes.filter(name => !info[name]);
    for (const { class_type: name, inputs } of Object.values(preset.graph)) {
      const field = preset.modelInputs[name];
      if (!field) continue;
      if (!info[name]) missing.push(name);
      else if (!comboOptions(info[name], name, field).includes(inputs[field])) missing.push(inputs[field]);
    }
    return {
      id, label: preset.label, description: preset.description, missing,
      stepControl: preset.stepControl, cfgControl: preset.cfgControl,
    };
  });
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
    !backgroundName && 'the BiRefNet background removal model',
    !remove && 'the RemoveBackground node',
    !edit && 'the TextEncodeQwenImageEditPlus node',
    !(ggufName || nativeName) && (ggufFile ? 'the ModelComputeDtype node' : 'Qwen Image Edit 2511 (GGUF Q4_K_M needs ComfyUI-GGUF)'),
    !clipName && 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
    !vaeName && 'qwen_image_vae.safetensors',
  ].filter(Boolean);
  if (missing.length) throw new RequestError(`ComfyUI is missing what photo compositing needs: ${missing.join(', ')}.`, 503);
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
  if (!result.prompt_id) throw new RequestError('ComfyUI did not return a job ID.', 502);
  return result.prompt_id;
}

createServer(async (req, res) => {
  try {
    const origin = `http://127.0.0.1:${port}`;
    if (![new URL(origin).host, `localhost:${port}`].includes(req.headers.host) ||
        req.headers['sec-fetch-site'] === 'cross-site' ||
        (req.headers.origin && ![origin, `http://localhost:${port}`].includes(req.headers.origin))) {
      throw new RequestError('Open this from the local MagicImage page.', 403);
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
      const local = mfluxWorkflow();
      const localWorkflows = local.models.length ? [local] : [];
      let comfyInfo;
      try {
        comfyInfo = await Promise.all([
          comfyJson('/object_info/CheckpointLoaderSimple'),
          comfyJson('/object_info/KSampler'),
          imageWorkflowOptions(),
          Promise.all(
            [
              'LatentUpscaleBy', 'UltralyticsDetectorProvider', 'FaceDetailer', 'LoadBackgroundRemovalModel',
              'RemoveBackground', 'JoinImageWithAlpha', 'LoraLoader', 'ControlNetLoader', 'ControlNetApplyAdvanced',
            ]
              .map(optionalInfo),
          ),
        ]);
      } catch (error) {
        if (!localWorkflows.length) throw error;
        return json(res, { custom: false, negativeEnabled: true, comfyOffline: true, comfyError: error.message, models: [], workflows: localWorkflows });
      }
      const [info, samplerInfo, workflows, extras] = comfyInfo;
      const [upscaleInfo, detectorInfo, detailerInfo, bgInfo, removeInfo, joinInfo, loraInfo, controlInfo, controlApplyInfo] = extras;
      const models = comboOptions(info, 'CheckpointLoaderSimple', 'ckpt_name');
      const inputs = samplerInfo.KSampler?.input?.required;
      const detectors = comboOptions(detectorInfo, 'UltralyticsDetectorProvider', 'model_name');
      const bgModels = comboOptions(bgInfo, 'LoadBackgroundRemovalModel', 'bg_removal_name');
      return json(res, {
        custom: false, negativeEnabled: true, models, workflows: [...localWorkflows, ...workflows],
        samplers: comboOptions(samplerInfo, 'KSampler', 'sampler_name'),
        schedulers: comboOptions(samplerInfo, 'KSampler', 'scheduler'),
        upscaleMethods: comboOptions(upscaleInfo, 'LatentUpscaleBy', 'upscale_method'),
        detectors, bgModels,
        addons: {
          dynamicPose: comboOptions(loraInfo, 'LoraLoader', 'lora_name').includes(dynamicPoseLora),
          openPose: Boolean(controlApplyInfo && comboOptions(controlInfo, 'ControlNetLoader', 'control_net_name').includes(openPoseModel)),
        },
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
        throw new RequestError('Translate at most 400 texts at a time, each at most 4000 characters.');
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
      const name = await uploadImage(input.image, subfolder);
      return json(res, { id: await queueGraph(compositionGraph(`${subfolder}/${name}`, input, models)) });
    }
    if (req.method === 'POST' && url.pathname === '/api/pose-image') {
      if (workflow || req.headers['content-type'] !== 'image/png') throw new RequestError('Choose an OpenPose skeleton image in PNG format.', 415);
      const png = await requestBytes(req, 12 * 1024 * 1024);
      pngSize(png);
      const image = new Blob([png], { type: 'image/png' });
      return json(res, { filename: await uploadImage(image, poseSubfolder) });
    }
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      const input = await body(req);
      const prompt = typeof input?.prompt === 'string' ? input.prompt.trim() : '';
      if (!prompt || prompt.length > 8002 || input.negative?.length > 8002) throw new RequestError('Enter a prompt. Prefix and prompt together can be at most 8002 characters.');
      if (!workflow && input.workflow === mfluxWorkflowId) return json(res, mfluxJob(input, prompt));
      const { graph, seed } = buildGraph(input, prompt);
      return json(res, { id: await queueGraph(graph), seed });
    }
    if (req.method === 'POST' && url.pathname === '/api/cancel') {
      const ids = (await body(req))?.ids;
      if (!Array.isArray(ids) || ids.length > 1000 || !ids.every(id => typeof id === 'string' && /^[\w-]+$/.test(id))) {
        throw new RequestError('The list of jobs to cancel is invalid.');
      }
      const local = mflux.cancel(ids.filter(id => id.startsWith('mflux-')));
      const comfyIds = ids.filter(id => !id.startsWith('mflux-'));
      if (!comfyIds.length) return json(res, local);
      const queue = await comfyJson('/queue');
      const running = (queue.queue_running || []).map(item => item?.[1]);
      const pending = new Set((queue.queue_pending || []).map(item => item?.[1]));
      const remove = comfyIds.filter(id => pending.has(id));
      if (remove.length) await comfy('/queue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delete: remove }) });
      const interrupted = running.some(id => comfyIds.includes(id));
      if (interrupted) await comfy('/interrupt', { method: 'POST' });
      return json(res, { removed: remove.length + local.removed, interrupted: interrupted || local.interrupted });
    }
    const job = /^\/api\/jobs\/([\w-]+)$/.exec(url.pathname);
    if (req.method === 'GET' && job) {
      const id = job[1];
      if (id.startsWith('mflux-')) return json(res, mflux.status(id));
      const history = (await comfyJson(`/history/${id}`))[id];
      if (!history) return json(res, { state: 'pending' });
      const failure = history.status?.messages?.find(([event]) => event === 'execution_error');
      if (history.status?.status_str === 'error' || failure) {
        return json(res, { state: 'failed', message: failure?.[1]?.exception_message || 'ComfyUI failed to run the job.' });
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
      if (type === 'mflux') {
        const path = filename && mflux.imageFile(filename, subfolder);
        if (!path) throw new RequestError('Cannot find the image mflux generated.', 404);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return await pipeline(createReadStream(path), res);
      }
      if (!filename || !['output', 'temp'].includes(type)) throw new RequestError('Invalid image parameters.');
      const image = await comfy('/view?' + new URLSearchParams({ filename, subfolder, type }));
      const contentType = image.headers.get('content-type')?.split(';')[0];
      if (!image.ok || !image.body || !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(contentType)) {
        await image.body?.cancel();
        throw new RequestError('Cannot read the image ComfyUI generated.', 502);
      }
      res.writeHead(200, { 'Content-Type': contentType });
      return await pipeline(Readable.fromWeb(image.body), res);
    }
    throw new RequestError('Page not found.', 404);
  } catch (error) {
    if (res.headersSent || res.destroyed) return res.destroy();
    if (!(error instanceof RequestError)) console.error(error);
    json(res, { message: error instanceof RequestError ? error.message : 'The local server ran into an error.' }, error.status || 500);
  }
}).listen(port, '127.0.0.1', () => console.log(`MagicImage: http://127.0.0.1:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    mflux.shutdown();
    process.exit(0);
  });
}
