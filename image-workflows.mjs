const qwen21ModelInputs = {
  UNETLoader: 'unet_name',
  CLIPLoader: 'clip_name',
  VAELoader: 'vae_name',
};

const qwen21Encoder = {
  clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image', device: 'default' } },
  vae: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
};

const qwen21OmniLora = { class_type: 'LoraLoader', inputs: {
  model: ['unet', 0], clip: ['clip', 0], lora_name: 'qwen_2.1_uncensored_omni_v0.1.safetensors', strength_model: 0.9, strength_clip: 1,
} };

function setQwen21Prompts(graph, positive, negative) {
  graph.text.inputs.prompt = positive;
  graph.text.inputs.negative_prompt = negative;
}

function setClipPrompts(graph, positive, negative) {
  graph.positive.inputs.text = positive;
  graph.negative.inputs.text = negative;
}

const qwen21Int8Nodes = ['TextEncodeQwenImage21', 'QwenImage21Cache'];
const qwen21StepRange = { min: 1, max: 200 };
const qwen21CfgControl = { min: 0, max: 100, default: 1 };
const qwen21Int8Graph = {
  ...qwen21Encoder,
  cache: { class_type: 'QwenImage21Cache', inputs: { model: ['unet', 0], device: 'auto', dtype: 'default' } },
  text: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['clip', 0], prompt: '', negative_prompt: '', resolution: 1024 } },
  latent: { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 1024, batch_size: 1 } },
};

const qwen21Int8 = {
  label: 'Qwen-Image 2.1 · ComfyUI INT8',
  description: '768 × 1024, Omni LoRA strength 0.9',
  stepControl: { ...qwen21StepRange, default: 30 },
  cfgControl: qwen21CfgControl,
  modelInputs: { ...qwen21ModelInputs, LoraLoader: 'lora_name' },
  requiredNodes: qwen21Int8Nodes,
  graph: {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors', weight_dtype: 'default' } },
    ...qwen21Int8Graph,
    lora: qwen21OmniLora,
    cache: { ...qwen21Int8Graph.cache, inputs: { ...qwen21Int8Graph.cache.inputs, model: ['lora', 0] } },
    text: { ...qwen21Int8Graph.text, inputs: { ...qwen21Int8Graph.text.inputs, clip: ['lora', 1] } },
    sampler: { class_type: 'KSampler', inputs: {
      model: ['cache', 0], positive: ['text', 0], negative: ['text', 1], latent_image: ['latent', 0],
      sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    } },
  },
  setPrompts: setQwen21Prompts,
};

const qwen21TurboInt8 = {
  label: 'Qwen-Image 2.1 · ComfyUI Turbo INT8',
  description: '768 × 1024, fast generation on the connected ComfyUI',
  stepControl: { ...qwen21StepRange, default: 8, hint: 'Turbo is tuned for 8 steps. Other step counts interpolate the original sigma schedule, so results may differ.' },
  cfgControl: { ...qwen21CfgControl, hint: 'Turbo defaults to CFG 1. Raising it can make generation slower.' },
  modelInputs: qwen21ModelInputs,
  requiredNodes: [...qwen21Int8Nodes, 'ManualSigmas', 'KSamplerSelect', 'RandomNoise', 'CFGGuider', 'SamplerCustomAdvanced'],
  graph: {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_turbo_int8_convrot.safetensors', weight_dtype: 'default' } },
    ...qwen21Int8Graph,
    sigmas: { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0' } },
    euler: { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    noise: { class_type: 'RandomNoise', inputs: {} },
    guider: { class_type: 'CFGGuider', inputs: { model: ['cache', 0], positive: ['text', 0], negative: ['text', 1] } },
    sampler: { class_type: 'SamplerCustomAdvanced', inputs: {
      noise: ['noise', 0], guider: ['guider', 0], sampler: ['euler', 0], sigmas: ['sigmas', 0], latent_image: ['latent', 0],
    } },
  },
  setPrompts: setQwen21Prompts,
  setSeed(graph, seed) {
    graph.noise.inputs.noise_seed = seed;
  },
  setSteps(graph, steps) {
    const inputs = graph.sigmas.inputs;
    const sigmas = inputs.sigmas.split(',').map(Number);
    const intervals = sigmas.length - 1;
    if (steps === intervals) return;
    const samples = Array.from({ length: steps }, (_, index) => {
      const position = index * intervals / steps;
      const left = Math.floor(position);
      const fraction = position - left;
      return (sigmas[left] + (sigmas[left + 1] - sigmas[left]) * fraction).toFixed(6);
    });
    inputs.sigmas = [...samples, sigmas.at(-1)].join(', ');
  },
};

const qwen21Bf16 = {
  label: 'Qwen-Image 2.1 · ComfyUI BF16 (Omni LoRA)',
  description: '1024 × 1024, 25 steps, Euler / simple, CFG 3.5, Omni LoRA strength 0.9',
  modelInputs: { ...qwen21ModelInputs, LoraLoader: 'lora_name' },
  requiredNodes: ['CLIPTextEncode', 'EmptyLatentImage', 'KSampler', 'VAEDecode', 'SaveImage'],
  graph: {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: 'qwen-image-2.1-step90000-bf16-comfy.safetensors', weight_dtype: 'default' } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_bf16.safetensors', type: 'qwen_image', device: 'default' } },
    vae: qwen21Encoder.vae,
    lora: qwen21OmniLora,
    positive: { class_type: 'CLIPTextEncode', inputs: { clip: ['lora', 1], text: '' } },
    negative: { class_type: 'CLIPTextEncode', inputs: { clip: ['lora', 1], text: '' } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width: 1024, height: 1024, batch_size: 1 } },
    sampler: { class_type: 'KSampler', inputs: {
      model: ['lora', 0], positive: ['positive', 0], negative: ['negative', 0], latent_image: ['latent', 0],
      steps: 25, cfg: 3.5, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    } },
  },
  setPrompts: setClipPrompts,
};

const qwen21 = {
  label: 'Qwen-Image 2.1 · Omni Turbo',
  description: '768 × 768, 8 steps, Omni Turbo LoRA',
  modelInputs: {
    ...qwen21ModelInputs,
    LoraLoaderModelOnly: 'lora_name',
  },
  requiredNodes: ['TextEncodeQwenImage21', 'QwenImage21Cache', 'ModelSamplingFlux'],
  graph: {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: 'qwen-image-2.1-step90000-FP8-comfy.safetensors', weight_dtype: 'default' } },
    ...qwen21Encoder,
    lora: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['unet', 0], lora_name: 'chatrlabs-omni-turbo-8step-fp32.safetensors', strength_model: 1 } },
    cache: { class_type: 'QwenImage21Cache', inputs: { model: ['lora', 0], device: 'auto', dtype: 'default' } },
    sampling: { class_type: 'ModelSamplingFlux', inputs: { model: ['cache', 0], max_shift: 0.6935483870967742, base_shift: 0.5, width: 768, height: 768 } },
    text: { class_type: 'TextEncodeQwenImage21', inputs: { clip: ['clip', 0], prompt: '', negative_prompt: '', resolution: 4096 } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 768, batch_size: 1 } },
    sampler: { class_type: 'KSampler', inputs: {
      model: ['sampling', 0], positive: ['text', 0], negative: ['text', 1], latent_image: ['latent', 0],
      steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    } },
  },
  setPrompts: setQwen21Prompts,
};

const qwen2512 = {
  label: 'Qwen-Image 2512 · GGUF Lightning',
  description: '624 × 624, 4 steps, Q4_K_M GGUF with the Lightning LoRA',
  modelInputs: {
    UnetLoaderGGUF: 'unet_name',
    CLIPLoaderGGUF: 'clip_name',
    VAELoader: 'vae_name',
    LoraLoaderModelOnly: 'lora_name',
  },
  requiredNodes: ['ModelSamplingAuraFlow', 'CFGNorm'],
  graph: {
    unet: { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'qwen-image-2512-Q4_K_M.gguf' } },
    clip: { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: 'Qwen2.5-VL-7B-Instruct-UD-Q4_K_XL.gguf', type: 'qwen_image' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
    lora: { class_type: 'LoraLoaderModelOnly', inputs: { model: ['unet', 0], lora_name: 'Qwen-Image-2512-Lightning-4steps-V1.0-bf16.safetensors', strength_model: 1 } },
    sampling: { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['lora', 0], shift: 3, sampling: 'flow' } },
    cfg: { class_type: 'CFGNorm', inputs: { model: ['sampling', 0], strength: 1, pre_cfg: false } },
    positive: { class_type: 'CLIPTextEncode', inputs: { clip: ['clip', 0], text: '' } },
    negative: { class_type: 'CLIPTextEncode', inputs: { clip: ['clip', 0], text: '' } },
    latent: { class_type: 'EmptySD3LatentImage', inputs: { width: 624, height: 624, batch_size: 1 } },
    sampler: { class_type: 'KSampler', inputs: {
      model: ['cfg', 0], positive: ['positive', 0], negative: ['negative', 0], latent_image: ['latent', 0],
      steps: 4, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
    } },
  },
  setPrompts: setClipPrompts,
};

export const imageWorkflows = new Map([
  ['qwen21-int8', qwen21Int8],
  ['qwen21-turbo-int8', qwen21TurboInt8],
  ['qwen21-bf16', qwen21Bf16],
  ['qwen21', qwen21],
  ['qwen2512', qwen2512],
]);

export function buildImageWorkflow(preset, {
  prompt, negative, seed, prefix, steps = preset.stepControl?.default, cfg = preset.cfgControl?.default,
}) {
  const graph = structuredClone(preset.graph);
  preset.setPrompts(graph, prompt, negative);
  if (preset.setSeed) preset.setSeed(graph, seed);
  else graph.sampler.inputs.seed = seed;
  if (preset.stepControl) {
    if (preset.setSteps) preset.setSteps(graph, steps);
    else graph.sampler.inputs.steps = steps;
  }
  if (preset.cfgControl) (graph.guider ?? graph.sampler).inputs.cfg = cfg;
  graph.decode = { class_type: 'VAEDecode', inputs: { samples: ['sampler', 0], vae: ['vae', 0] } };
  graph.save = { class_type: 'SaveImage', inputs: { filename_prefix: prefix, images: ['decode', 0] } };
  return graph;
}
