// 每個模型的預設參數。checkpoint 檔名會依 match 自動對應到範本，也可以在頁面上手動切換。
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
  pony: {
    label: 'Pony Diffusion V6 XL',
    match: /pony|(^|[\\/])v6\.safetensors$/i,
    note: 'Pony V6 修正版工作流：構圖 → Hires Fix 1.5× → 修臉 → 修手 → 自動去背。CLIP 必須設為 −2。',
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
    note: '與 Pony 相同的細修流程：構圖 → Hires Fix → 修臉 → 修手。Illustrious 使用 Danbooru 標籤與品質標籤，CFG 建議 5～7。',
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
    label: 'Juggernaut XL（寫實）',
    match: /juggernaut/i,
    note: '寫實系 SDXL：建議 DPM++ 2M SDE Karras、CFG 3～6、不跳 CLIP。人像可開啟修臉。',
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
    note: '原版 SDXL：1024 解析度、Euler、CFG 7。',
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
    label: '通用（SD 1.5 / 其他）',
    match: /$^/,
    note: '一般模型的基本流程。SD 1.5 建議 512 × 512 或 512 × 768。',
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
