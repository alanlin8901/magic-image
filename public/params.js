import { profiles, detectProfile } from './profiles.js';
import { deepMerge, isObject } from './common.js';

const overrideKeys = ['width', 'height', 'batchSize', 'clip', 'base', 'hires', 'face', 'hand', 'background'];

export function describe(v) {
  return [
    `${v.width} × ${v.height}`, `${v.base?.steps} 步`,
    v.hires?.enabled && `Hires ${v.hires.scale}×`, v.face?.enabled && '修臉', v.hand?.enabled && '修手', v.background?.enabled && '去背',
  ].filter(Boolean).join(' · ');
}

const storageKey = 'magicimage.model-settings.v1';

const samplerFields = (prefix, minDenoise = 0) => [
  { key: `${prefix}.steps`, label: '步數（Steps）', type: 'int', min: 1, max: 200 },
  { key: `${prefix}.cfg`, label: 'CFG', type: 'float', min: 0, max: 30, step: 0.1 },
  { key: `${prefix}.sampler`, label: '採樣器', type: 'select', options: 'samplers' },
  { key: `${prefix}.scheduler`, label: '排程器', type: 'select', options: 'schedulers' },
  { key: `${prefix}.denoise`, label: '去噪強度', type: 'float', min: minDenoise, max: 1, step: 0.01 },
];

const detailerFields = prefix => [
  { key: `${prefix}.detector`, label: '偵測模型', type: 'select', options: 'detectors', wide: true },
  ...samplerFields(prefix, 0.01),
  { key: `${prefix}.guideSize`, label: 'Guide size', type: 'int', min: 64, max: 2048, step: 8 },
  { key: `${prefix}.maxSize`, label: 'Max size', type: 'int', min: 64, max: 4096, step: 8 },
  { key: `${prefix}.bboxThreshold`, label: '偵測門檻', type: 'float', min: 0, max: 1, step: 0.01 },
  { key: `${prefix}.bboxDilation`, label: '遮罩擴張', type: 'int', min: -512, max: 512 },
  { key: `${prefix}.cropFactor`, label: '裁切倍率', type: 'float', min: 1, max: 10, step: 0.1 },
  { key: `${prefix}.feather`, label: '羽化', type: 'int', min: 0, max: 100 },
  { key: `${prefix}.cycle`, label: '重複修飾次數', type: 'int', min: 1, max: 10 },
  { key: `${prefix}.prompt`, label: '附加提示詞（接在正面提示詞後）', type: 'text', wide: true },
];

const sections = [
  { title: '基本設定', open: true, fields: [
    { key: 'sizePreset', label: '尺寸', type: 'size', wide: true },
    { key: 'width', label: '寬度', type: 'int', min: 256, max: 2048, step: 8 },
    { key: 'height', label: '高度', type: 'int', min: 256, max: 2048, step: 8 },
    { key: 'batchSize', label: '每次張數', type: 'int', min: 1, max: 16 },
    { key: 'clip', label: 'CLIP 最後一層', type: 'int', min: -24, max: 0, hint: '0 為模型預設，Pony／Illustrious 用 −2' },
    { key: 'seed', label: 'Seed', type: 'int', min: 0, max: 9007199254740991, optional: true, placeholder: '留空隨機', wide: true },
  ] },
  { title: '第一階段：構圖', fields: samplerFields('base') },
  { title: 'Hires Fix：放大後修細節', toggle: 'hires', feature: 'hires', fields: [
    { key: 'hires.scale', label: '放大倍率', type: 'float', min: 1, max: 4, step: 0.05 },
    { key: 'hires.method', label: '放大方式', type: 'select', options: 'upscaleMethods' },
    ...samplerFields('hires'),
  ] },
  { title: '修臉 FaceDetailer', toggle: 'face', feature: 'detailer', fields: detailerFields('face') },
  { title: '修手 HandDetailer', toggle: 'hand', feature: 'detailer', fields: detailerFields('hand') },
  { title: '自動去背（透明背景）', toggle: 'background', feature: 'background', fields: [
    { key: 'background.model', label: '去背模型', type: 'select', options: 'bgModels', wide: true },
  ] },
];

const missingFeature = {
  hires: 'ComfyUI 缺少 LatentUpscaleBy 節點。',
  detailer: '需要 Impact Pack、Impact Subpack 和 ultralytics 偵測模型。',
  background: '需要 ComfyUI 內建去背節點和 models/background_removal 中的模型。',
};

const getPath = (object, key) => key.split('.').reduce((value, part) => value?.[part], object);
function setPath(object, key, value) {
  const parts = key.split('.');
  const last = parts.pop();
  const target = parts.reduce((value, part) => (value[part] ??= {}), object);
  target[last] = value;
}
const fieldId = key => `p-${key.replace(/\./g, '-')}`;
const optionLabel = name => name === 'euler_ancestral' ? 'Euler a' : name;

export function createParams(root, { onTags } = {}) {
  let config = { models: [], features: {} };
  let store = {};
  try { store = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; } catch { store = {}; }
  let profileKey = 'generic';
  let disabled = true;

  root.innerHTML = `
    <div class="settings-row model-row">
      <div><label for="model">Checkpoint</label><select id="model" required></select></div>
      <div><label for="profile">參數範本</label><select id="profile"></select></div>
    </div>
    <p id="profile-note" class="profile-note"></p>
    <div class="presets">
      <button id="apply-tags" type="button">加入此模型的品質標籤</button>
      <button id="reset-params" type="button">恢復此模型預設</button>
    </div>`;
  const model = root.querySelector('#model');
  const profile = root.querySelector('#profile');
  profile.replaceChildren(...Object.entries(profiles).map(([key, item]) => new Option(item.label, key)));
  const fields = new Map();
  const toggles = new Map();

  for (const item of sections) {
    const details = document.createElement('details');
    details.className = 'param-section';
    details.open = Boolean(item.open);
    const summary = document.createElement('summary');
    summary.textContent = item.title;
    details.append(summary);
    const grid = document.createElement('div');
    grid.className = 'param-grid';
    if (item.toggle) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      summary.append(' ', badge);
      const row = document.createElement('label');
      row.className = 'check wide';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = fieldId(`${item.toggle}.enabled`);
      const missing = document.createElement('small');
      missing.className = 'missing';
      row.append(box, ' 啟用此步驟');
      grid.append(row, missing);
      toggles.set(item.toggle, { box, badge, missing, item });
    }
    for (const spec of item.fields) {
      const wrap = document.createElement('div');
      if (spec.wide) wrap.className = 'wide';
      const label = document.createElement('label');
      label.htmlFor = fieldId(spec.key);
      label.textContent = spec.label;
      let field;
      if (spec.type === 'select' || spec.type === 'size') {
        field = document.createElement('select');
      } else if (spec.type === 'text') {
        field = document.createElement('textarea');
        field.rows = 2;
        field.maxLength = 4000;
      } else {
        field = document.createElement('input');
        field.type = 'number';
        field.min = spec.min;
        field.max = spec.max;
        field.step = spec.step ?? (spec.type === 'int' ? 1 : 'any');
        field.required = !spec.optional;
        if (spec.placeholder) field.placeholder = spec.placeholder;
      }
      field.id = fieldId(spec.key);
      wrap.append(label, field);
      if (spec.hint) {
        const hint = document.createElement('small');
        hint.textContent = spec.hint;
        wrap.append(hint);
      }
      grid.append(wrap);
      fields.set(spec.key, { field, spec, section: item });
    }
    details.append(grid);
    root.append(details);
  }

  const sizeField = fields.get('sizePreset').field;
  const width = fields.get('width').field;
  const height = fields.get('height').field;

  function setSelect(field, options, value) {
    const list = [...options];
    if (value !== undefined && value !== '' && !list.includes(value)) list.push(value);
    field.replaceChildren(...list.map(name => new Option(options.includes(name) ? optionLabel(name) : `${name}（ComfyUI 中找不到）`, name)));
    if (value !== undefined && value !== '') field.value = value;
  }

  function renderSizes() {
    const sizes = profiles[profileKey].sizes;
    sizeField.replaceChildren(...sizes.map(([w, h]) => new Option(`${w} × ${h}`, `${w}x${h}`)), new Option('自訂尺寸', 'custom'));
    const current = `${width.value}x${height.value}`;
    sizeField.value = sizes.some(([w, h]) => `${w}x${h}` === current) ? current : 'custom';
  }

  function writeValues(values) {
    for (const [key, { field, spec }] of fields) {
      if (spec.type === 'size') continue;
      const value = getPath(values, key);
      if (spec.type === 'select') setSelect(field, config[spec.options] || [], value);
      else field.value = value ?? '';
    }
    for (const [key, { box }] of toggles) box.checked = getPath(values, `${key}.enabled`) === true;
    renderSizes();
    refresh();
  }

  function readValues() {
    const values = {};
    for (const [key, { field, spec }] of fields) {
      if (spec.type === 'size') continue;
      if (spec.type === 'int' || spec.type === 'float') {
        if (field.value !== '') setPath(values, key, field.valueAsNumber);
      } else setPath(values, key, field.value);
    }
    for (const [key, { box }] of toggles) setPath(values, `${key}.enabled`, box.checked);
    return values;
  }

  function save() {
    if (!model.value) return;
    store[model.value] = { profile: profileKey, values: readValues() };
    try { localStorage.setItem(storageKey, JSON.stringify(store)); } catch { /* 無法儲存時仍可使用 */ }
  }

  function refresh() {
    for (const [, { box, badge, missing, item }] of toggles) {
      const available = config.features?.[item.feature] !== false;
      box.disabled = disabled || !available;
      missing.textContent = available ? '' : missingFeature[item.feature];
      const on = box.checked && available;
      badge.textContent = on ? '開' : '關';
      badge.classList.toggle('on', on);
    }
    for (const [, { field, section }] of fields) {
      const toggle = section.toggle && toggles.get(section.toggle);
      field.disabled = disabled || Boolean(toggle && (!toggle.box.checked || toggle.box.disabled));
    }
    model.disabled = disabled;
    profile.disabled = disabled;
    root.querySelector('#apply-tags').disabled = disabled;
    root.querySelector('#reset-params').disabled = disabled;
    root.querySelector('#apply-tags').hidden = !profiles[profileKey].tags.positive && !profiles[profileKey].tags.negative;
    root.querySelector('#profile-note').textContent = profiles[profileKey].note;
  }

  function useProfile(key, values) {
    profileKey = profiles[key] ? key : 'generic';
    profile.value = profileKey;
    writeValues(structuredClone(values || profiles[profileKey].values));
  }

  function loadModel() {
    const saved = store[model.value];
    if (saved && profiles[saved.profile]) useProfile(saved.profile, { ...structuredClone(profiles[saved.profile].values), ...saved.values });
    else useProfile(detectProfile(model.value));
  }

  model.addEventListener('change', loadModel);
  profile.addEventListener('change', () => { useProfile(profile.value); save(); });
  root.querySelector('#reset-params').addEventListener('click', () => { useProfile(profileKey); save(); });
  root.querySelector('#apply-tags').addEventListener('click', () => onTags?.(profiles[profileKey].tags));
  sizeField.addEventListener('change', () => {
    if (sizeField.value !== 'custom') [width.value, height.value] = sizeField.value.split('x');
    save();
  });
  root.addEventListener('input', event => {
    if (event.target === width || event.target === height) renderSizes();
    if (event.target !== model && event.target !== profile && event.target !== sizeField) save();
  });
  root.addEventListener('change', event => {
    if (event.target.type === 'checkbox') { refresh(); save(); }
  });
  root.addEventListener('invalid', event => {
    const details = event.target.closest('details');
    if (details) details.open = true;
  }, true);

  return {
    setConfig(next) {
      config = next;
      const previous = model.value;
      model.replaceChildren(...(config.models || []).map(name => new Option(name, name)));
      if (config.models?.includes(previous)) model.value = previous;
      loadModel();
    },
    setDisabled(value) {
      disabled = value;
      refresh();
    },
    get model() { return model.value; },
    get profileLabel() { return profiles[profileKey].label; },
    collect(overrides = []) {
      const values = readValues();
      for (const override of overrides) {
        if (isObject(override)) deepMerge(values, Object.fromEntries(Object.entries(override).filter(([key]) => overrideKeys.includes(key))));
      }
      for (const [key, { item }] of toggles) {
        if (!values[key]?.enabled || config.features?.[item.feature] === false) values[key] = { enabled: false };
      }
      return { model: model.value, ...values };
    },
    summary() {
      return describe(this.collect());
    },
  };
}
