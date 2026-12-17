// Default parameters per model. A checkpoint's file name picks a profile through match; the page can also switch it by hand.
const off = { enabled: false };

const sampler = (steps, cfg, sampler, scheduler, denoise) => ({ steps, cfg, sampler, scheduler, denoise });

const detailers = ({ cfg, sampler: name, scheduler, faceDenoise = 0.3, handDenoise = 0.45, enabled = true }) => ({
  face: {
    enabled, detector: 'bbox/face_yolov8m.pt', ...sampler(20, cfg, name, scheduler, faceDenoise),
    guideSize: 512, maxSize: 1024, bboxThreshold: 0.5, bboxDilation: 10, cropFactor: 3, feather: 5, cycle: 1,
    prompt: 'detailed eyes, beautiful detailed face',
  },
  hand: {
    enabled, detector: 'bbox/hand_yolov8s.pt', ...sampler(20, cfg, name, scheduler, handDenoise),
    guideSize: 512, maxSize: 1024, bboxThreshold: 0.4, bboxDilation: 10, cropFactor: 2.5, feather: 5, cycle: 1,
    prompt: '',
  },
});

export const sdxlSizes = [[1024, 1024], [832, 1216], [1216, 832], [896, 1152], [1152, 896], [768, 1344], [1344, 768]];

export const profiles = {
  nova: {
    label: 'Nova Anime3D XL v6',
    match: /nova[-_ ]?anime[-_ ]?3d/i,
    note: 'Defaults of the Nova Anime3D workflow: 768 × 1024, 25 steps Euler a, CFG 4.5.',
    sizes: [[768, 1024], [1024, 768], ...sdxlSizes],
    values: {
      width: 768, height: 1024, batchSize: 1, clip: 0,
      base: sampler(25, 4.5, 'euler_ancestral', 'normal', 1),
      hires: { ...off, scale: 1.5, method: 'nearest-exact', ...sampler(15, 4.5, 'euler_ancestral', 'normal', 0.4) },
      ...detailers({ cfg: 4.5, sampler: 'euler_ancestral', scheduler: 'normal', enabled: false }),
      background: { ...off, model: 'BiRefNet.safetensors' },
    },
    tags: {
      positive: 'masterpiece, best quality, amazing quality, very aesthetic, ultra-detailed',
      negative: 'worst quality, bad quality, lowres, bad anatomy, bad hands, extra fingers, missing fingers, blurry, watermark, signature, text',
    },
  },
  dreamshaper: {
    label: 'DreamShaper XL Lightning',
    match: /dreamshaper.*lightning/i,
    note: 'Lightning versions use 4 steps of DPM++ SDE, Karras, CFG 2.',
    sizes: [[1024, 768], [768, 1024], ...sdxlSizes],
    values: {
      width: 1024, height: 768, batchSize: 1, clip: 0,
      base: sampler(4, 2, 'dpmpp_sde', 'karras', 1),
      hires: { ...off, scale: 1.5, method: 'nearest-exact', ...sampler(4, 2, 'dpmpp_sde', 'karras', 0.4) },
      ...detailers({ cfg: 2, sampler: 'dpmpp_sde', scheduler: 'karras', enabled: false }),
      background: { ...off, model: 'BiRefNet.safetensors' },
    },
    tags: { positive: '', negative: '' },
  },
  pony: {
    label: 'Pony Diffusion V6 XL',
    match: /pony|(^|[\\/])v6\.safetensors$/i,
    note: 'Pony V6 fixed workflow: composition → hires fix 1.5× → face fix → hand fix → background removal. CLIP must be −2.',
    sizes: sdxlSizes,
    values: {
      width: 832, height: 1216, batchSize: 1, clip: -2,
      base: sampler(25, 7, 'euler_ancestral', 'karras', 1),
      hires: { enabled: true, scale: 1.5, method: 'nearest-exact', ...sampler(15, 7, 'euler_ancestral', 'karras', 0.45) },
      ...detailers({ cfg: 7, sampler: 'euler_ancestral', scheduler: 'karras' }),
      background: { enabled: true, model: 'BiRefNet.safetensors' },
    },
    tags: {
      positive: 'score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up, source_anime',
      negative: 'score_4, score_5, score_6, source_cartoon, lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, username, blurry, deformed, fused fingers',
    },
  },
  illustrious: {
    label: 'Illustrious-XL v2.0',
    match: /illustrious/i,
    note: 'The same refining pipeline as Pony: composition → hires fix → face fix → hand fix. Illustrious uses Danbooru tags and quality tags; CFG 5–7 is recommended.',
    sizes: [...sdxlSizes, [1536, 1536], [1248, 1824], [1824, 1248]],
    values: {
      width: 832, height: 1216, batchSize: 1, clip: -2,
      base: sampler(28, 6, 'euler_ancestral', 'normal', 1),
      hires: { enabled: true, scale: 1.5, method: 'nearest-exact', ...sampler(15, 6, 'euler_ancestral', 'normal', 0.4) },
      ...detailers({ cfg: 6, sampler: 'euler_ancestral', scheduler: 'normal', faceDenoise: 0.35, handDenoise: 0.4 }),
      background: { enabled: false, model: 'BiRefNet.safetensors' },
    },
    tags: {
      positive: 'masterpiece, best quality, amazing quality, very aesthetic, absurdres, newest',
      negative: 'worst quality, low quality, bad quality, lowres, bad anatomy, bad hands, extra digits, fewer digits, missing fingers, jpeg artifacts, signature, watermark, username, blurry, text, artist name',
    },
  },
  juggernaut: {
    label: 'Juggernaut XL (photoreal)',
    match: /juggernaut/i,
    note: 'Photoreal SDXL: DPM++ 2M SDE Karras, CFG 3–6, no CLIP skip. Turn on the face fix for portraits.',
    sizes: sdxlSizes,
    values: {
      width: 832, height: 1216, batchSize: 1, clip: 0,
      base: sampler(32, 4.5, 'dpmpp_2m_sde', 'karras', 1),
      hires: { enabled: false, scale: 1.5, method: 'nearest-exact', ...sampler(15, 4.5, 'dpmpp_2m_sde', 'karras', 0.35) },
      ...detailers({ cfg: 4.5, sampler: 'dpmpp_2m_sde', scheduler: 'karras', faceDenoise: 0.3, handDenoise: 0.4, enabled: false }),
      background: { enabled: false, model: 'BiRefNet.safetensors' },
    },
    tags: {
      positive: 'photograph, high detail, sharp focus',
      negative: 'cartoon, anime, illustration, painting, lowres, blurry, bad anatomy, bad hands, watermark, text',
    },
  },
  sdxl: {
    label: 'SDXL Base 1.0',
    match: /sd_xl_base|sdxl/i,
    note: 'Base SDXL: 1024 resolution, Euler, CFG 7.',
    sizes: sdxlSizes,
    values: {
      width: 1024, height: 1024, batchSize: 1, clip: 0,
      base: sampler(30, 7, 'euler', 'normal', 1),
      hires: { enabled: false, scale: 1.5, method: 'nearest-exact', ...sampler(15, 7, 'euler', 'normal', 0.4) },
      ...detailers({ cfg: 7, sampler: 'euler', scheduler: 'normal', enabled: false }),
      background: { ...off, model: 'BiRefNet.safetensors' },
    },
    tags: { positive: '', negative: 'lowres, blurry, watermark, text' },
  },
  generic: {
    label: 'Generic (SD 1.5 / other)',
    match: /$^/,
    note: 'Basic pipeline for other models. For SD 1.5 use 512 × 512 or 512 × 768.',
    sizes: [[512, 512], [512, 768], [768, 512], ...sdxlSizes],
    values: {
      width: 1024, height: 1024, batchSize: 1, clip: 0,
      base: sampler(25, 7, 'euler', 'normal', 1),
      hires: { enabled: false, scale: 1.5, method: 'nearest-exact', ...sampler(15, 7, 'euler', 'normal', 0.45) },
      ...detailers({ cfg: 7, sampler: 'euler', scheduler: 'normal', enabled: false }),
      background: { ...off, model: 'BiRefNet.safetensors' },
    },
    tags: { positive: '', negative: '' },
  },
};

export function detectProfile(checkpoint = '') {
  return Object.entries(profiles).find(([, profile]) => profile.match.test(checkpoint))?.[0] || 'generic';
}
