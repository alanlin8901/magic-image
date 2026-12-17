import { profiles, detectProfile } from './profiles.js';
import { api, deepMerge, isObject } from './common.js';

const overrideKeys = ['width', 'height', 'batchSize', 'clip', 'base', 'hires', 'face', 'hand', 'background'];

export function describe(v) {
  return [
    `${v.width} × ${v.height}`, `${v.base?.steps} steps`,
    v.hires?.enabled && `Hires ${v.hires.scale}×`, v.face?.enabled && 'face fix', v.hand?.enabled && 'hand fix', v.background?.enabled && 'background removal',
    v.dynamicPose && 'DynamicPose', v.poseImage && 'OpenPose',
  ].filter(Boolean).join(' · ');
}

const storageKey = 'magicimage.model-settings.v1';

const samplerFields = (prefix, minDenoise = 0) => [
  { key: `${prefix}.steps`, label: 'Steps', type: 'int', min: 1, max: 200 },
  { key: `${prefix}.cfg`, label: 'CFG', type: 'float', min: 0, max: 30, step: 0.1 },
  { key: `${prefix}.sampler`, label: 'Sampler', type: 'select', options: 'samplers' },
  { key: `${prefix}.scheduler`, label: 'Scheduler', type: 'select', options: 'schedulers' },
  { key: `${prefix}.denoise`, label: 'Denoise', type: 'float', min: minDenoise, max: 1, step: 0.01 },
];

const detailerFields = prefix => [
  { key: `${prefix}.detector`, label: 'Detection model', type: 'select', options: 'detectors', wide: true },
  ...samplerFields(prefix, 0.01),
  { key: `${prefix}.guideSize`, label: 'Guide size', type: 'int', min: 64, max: 2048, step: 8 },
  { key: `${prefix}.maxSize`, label: 'Max size', type: 'int', min: 64, max: 4096, step: 8 },
  { key: `${prefix}.bboxThreshold`, label: 'Detection threshold', type: 'float', min: 0, max: 1, step: 0.01 },
  { key: `${prefix}.bboxDilation`, label: 'Mask dilation', type: 'int', min: -512, max: 512 },
  { key: `${prefix}.cropFactor`, label: 'Crop factor', type: 'float', min: 1, max: 10, step: 0.1 },
  { key: `${prefix}.feather`, label: 'Feather', type: 'int', min: 0, max: 100 },
  { key: `${prefix}.cycle`, label: 'Refine cycles', type: 'int', min: 1, max: 10 },
  { key: `${prefix}.prompt`, label: 'Extra prompt (appended to the positive prompt)', type: 'text', wide: true },
];

const sections = [
  { title: 'Basics', open: true, fields: [
    { key: 'sizePreset', label: 'Size', type: 'size', wide: true },
    { key: 'width', label: 'Width', type: 'int', min: 256, max: 2048, step: 8 },
    { key: 'height', label: 'Height', type: 'int', min: 256, max: 2048, step: 8 },
    { key: 'batchSize', label: 'Images per run', type: 'int', min: 1, max: 16 },
    { key: 'clip', label: 'CLIP last layer', type: 'int', min: -24, max: 0, hint: '0 is the model default; Pony / Illustrious use −2' },
    { key: 'seed', label: 'Seed', type: 'int', min: 0, max: 9007199254740991, optional: true, placeholder: 'Empty for random', wide: true },
  ] },
  { title: 'First pass: composition', fields: samplerFields('base') },
  { title: 'Hires fix: upscale and refine detail', toggle: 'hires', feature: 'hires', fields: [
    { key: 'hires.scale', label: 'Scale', type: 'float', min: 1, max: 4, step: 0.05 },
    { key: 'hires.method', label: 'Upscale method', type: 'select', options: 'upscaleMethods' },
    ...samplerFields('hires'),
  ] },
  { title: 'Face fix (FaceDetailer)', toggle: 'face', feature: 'detailer', fields: detailerFields('face') },
  { title: 'Hand fix (HandDetailer)', toggle: 'hand', feature: 'detailer', fields: detailerFields('hand') },
  { title: 'Background removal (transparent background)', toggle: 'background', feature: 'background', fields: [
    { key: 'background.model', label: 'Background removal model', type: 'select', options: 'bgModels', wide: true },
  ] },
];

const missingFeature = {
  hires: 'ComfyUI is missing the LatentUpscaleBy node.',
  detailer: 'Needs Impact Pack, Impact Subpack and an ultralytics detection model.',
  background: 'Needs the built-in ComfyUI background removal nodes and a model in models/background_removal.',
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
      <div><label for="profile">Parameter profile</label><select id="profile"></select></div>
    </div>
    <p id="profile-note" class="profile-note"></p>
    <div class="presets">
      <button id="apply-tags" type="button">Add this model’s quality tags</button>
      <button id="reset-params" type="button">Reset to model defaults</button>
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
      row.append(box, ' Enable this step');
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

  const addons = document.createElement('details');
  addons.className = 'param-section';
  addons.hidden = true;
  addons.innerHTML = `
    <summary>SDXL pose control</summary>
    <div class="param-grid">
      <label class="check wide" id="dynamic-pose-field"><input type="checkbox" id="dynamic-pose"> DynamicPose Illustrious LoRA</label>
      <div class="wide" id="open-pose-field">
        <label for="open-pose">OpenPose skeleton image</label>
        <input type="file" id="open-pose" accept=".png,image/png" aria-describedby="open-pose-hint">
        <small class="hint" id="open-pose-hint">Choose a PNG with a drawn skeleton, up to 12 MB and 32–1600 pixels wide and high. Batch generation shares the same skeleton image.</small>
        <button type="button" id="clear-open-pose" hidden>Remove skeleton image</button>
      </div>
    </div>`;
  root.append(addons);
  const dynamicPose = addons.querySelector('#dynamic-pose');
  const openPose = addons.querySelector('#open-pose');
  const clearPose = addons.querySelector('#clear-open-pose');
  const poseAvailable = () => profileKey !== 'generic' && Boolean(config.addons?.openPose);
  const loraAvailable = () => ['nova', 'illustrious'].includes(profileKey) && Boolean(config.addons?.dynamicPose);
  clearPose.addEventListener('click', () => { openPose.value = ''; refresh(); });
  openPose.addEventListener('change', refresh);

  const sizeField = fields.get('sizePreset').field;
  const width = fields.get('width').field;
  const height = fields.get('height').field;

  function setSelect(field, options, value) {
    const list = [...options];
    if (value !== undefined && value !== '' && !list.includes(value)) list.push(value);
    field.replaceChildren(...list.map(name => new Option(options.includes(name) ? optionLabel(name) : `${name} (not found in ComfyUI)`, name)));
    if (value !== undefined && value !== '') field.value = value;
  }

  function renderSizes() {
    const sizes = profiles[profileKey].sizes;
    sizeField.replaceChildren(...sizes.map(([w, h]) => new Option(`${w} × ${h}`, `${w}x${h}`)), new Option('Custom size', 'custom'));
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
    try { localStorage.setItem(storageKey, JSON.stringify(store)); } catch { /* Still usable if it cannot be stored */ }
  }

  function refresh() {
    for (const [, { box, badge, missing, item }] of toggles) {
      const available = config.features?.[item.feature] !== false;
      box.disabled = disabled || !available;
      missing.textContent = available ? '' : missingFeature[item.feature];
      const on = box.checked && available;
      badge.textContent = on ? 'On' : 'Off';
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
    addons.hidden = !poseAvailable() && !loraAvailable();
    addons.querySelector('#dynamic-pose-field').hidden = !loraAvailable();
    addons.querySelector('#open-pose-field').hidden = !poseAvailable();
    dynamicPose.disabled = disabled || !loraAvailable();
    openPose.disabled = disabled || !poseAvailable();
    clearPose.disabled = disabled;
    clearPose.hidden = !openPose.files.length;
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
    if (addons.contains(event.target)) return;
    if (event.target === width || event.target === height) renderSizes();
    if (event.target !== model && event.target !== profile && event.target !== sizeField) save();
  });
  root.addEventListener('change', event => {
    if (addons.contains(event.target)) return;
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
    async uploadPose() {
      const file = openPose.files[0];
      if (!poseAvailable() || !file) return undefined;
      if (file.size > 12 * 1024 * 1024) throw new Error('The OpenPose skeleton image can be at most 12 MB.');
      const { filename } = await api('/api/pose-image', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: file });
      return filename;
    },
    collect(overrides = []) {
      const values = readValues();
      for (const override of overrides) {
        if (isObject(override)) deepMerge(values, Object.fromEntries(Object.entries(override).filter(([key]) => overrideKeys.includes(key))));
      }
      for (const [key, { item }] of toggles) {
        if (!values[key]?.enabled || config.features?.[item.feature] === false) values[key] = { enabled: false };
      }
      return { model: model.value, ...values, ...(loraAvailable() && dynamicPose.checked ? { dynamicPose: true } : {}) };
    },
    summary() {
      return describe(this.collect());
    },
  };
}
