export const get = id => document.getElementById(id);

const mfluxSizes = [[1024, 1024], [832, 1216], [1216, 832], [768, 768], [1328, 1328], [928, 1664], [1664, 928], [1104, 1472], [1472, 1104]];
const mfluxKey = 'magicimage.mflux-settings.v1';

// Parameter panel for the mflux (local MLX) workflow
function createMfluxPanel(anchor, change) {
  const panel = document.createElement('details');
  panel.className = 'param-section mflux-panel';
  panel.open = true;
  panel.hidden = true;
  panel.innerHTML = `
    <summary>mflux parameters</summary>
    <div class="param-grid">
      <div class="wide"><label for="mflux-model">Model</label><select id="mflux-model"></select></div>
      <div class="wide"><label for="mflux-size">Size</label><select id="mflux-size"></select></div>
      <div><label for="mflux-width">Width</label><input id="mflux-width" type="number" min="256" max="2048" step="16" required></div>
      <div><label for="mflux-height">Height</label><input id="mflux-height" type="number" min="256" max="2048" step="16" required></div>
      <div><label for="mflux-steps">Steps</label><input id="mflux-steps" type="number" min="1" max="200" step="1" required></div>
      <div><label for="mflux-guidance">Guidance</label><input id="mflux-guidance" type="number" min="0" max="20" step="0.1" required></div>
      <small class="wide">The negative prompt is used only when Guidance is above 1 and a negative prompt is set (true CFG), which roughly doubles the time per step. At 1 the negative prompt is ignored and generation is fastest.</small>
      <small class="wide warning" id="mflux-warning" hidden>With Guidance above 1, too few steps produce a dark grid pattern. Use 30 steps or more, or set Guidance to 1.</small>
      <div><label for="mflux-seed">Seed</label><input id="mflux-seed" type="number" min="0" max="4294967295" step="1" placeholder="Empty for random"></div>
      <div><label for="mflux-cache">Step cache</label><input id="mflux-cache" type="number" min="0" max="0.5" step="0.05" required><small>0 is off; 0.25 is about 1.4× faster with slightly less detail</small></div>
      <label class="check wide"><input id="mflux-tiling" type="checkbox"> Tiled VAE decoding (saves memory at large sizes)</label>
    </div>
    <div class="presets">
      <button type="button" id="mflux-quality">Quality preset</button>
      <button type="button" id="mflux-fast">Fast preview</button>
    </div>`;
  anchor.after(panel);
  const $ = id => panel.querySelector(`#mflux-${id}`);
  const fields = { width: $('width'), height: $('height'), steps: $('steps'), guidance: $('guidance'), seed: $('seed'), stepCache: $('cache') };
  let models = [];
  let store = {};
  try { store = JSON.parse(localStorage.getItem(mfluxKey) || '{}') || {}; } catch { store = {}; }

  const current = () => models.find(item => item.id === $('model').value) ?? models[0];
  function renderSize() {
    const value = `${fields.width.value}x${fields.height.value}`;
    $('size').value = mfluxSizes.some(([w, h]) => `${w}x${h}` === value) ? value : 'custom';
  }
  function warn() {
    $('warning').hidden = !(fields.guidance.valueAsNumber > 1 && fields.steps.valueAsNumber < 20);
  }
  function write(values) {
    for (const [key, field] of Object.entries(fields)) field.value = values[key] ?? '';
    $('tiling').checked = values.vaeTiling === true;
    renderSize();
    warn();
  }
  function defaults(fast = false) {
    const model = current();
    const base = { width: 1024, height: 1024, stepCache: 0, ...model?.defaults };
    return fast && !model?.turbo ? { ...base, steps: 16, guidance: 1, stepCache: 0.25 } : base;
  }
  function read() {
    const values = Object.fromEntries(Object.entries(fields).filter(([, field]) => field.value !== '').map(([key, field]) => [key, field.valueAsNumber]));
    return { ...values, vaeTiling: $('tiling').checked };
  }
  function save() {
    if (!current()) return;
    store[current().id] = read();
    try { localStorage.setItem(mfluxKey, JSON.stringify(store)); } catch { /* Keep the current values if they cannot be stored */ }
  }
  function load() {
    const model = current();
    if (model) write({ ...defaults(), ...store[model.id] });
  }

  $('size').replaceChildren(...mfluxSizes.map(([w, h]) => new Option(`${w} × ${h}`, `${w}x${h}`)), new Option('Custom size', 'custom'));
  $('size').addEventListener('change', () => {
    if ($('size').value !== 'custom') [fields.width.value, fields.height.value] = $('size').value.split('x');
    save();
  });
  $('model').addEventListener('change', () => { load(); change(); });
  $('quality').addEventListener('click', () => { write(defaults()); save(); });
  $('fast').addEventListener('click', () => { write(defaults(true)); save(); });
  panel.addEventListener('input', event => {
    if (event.target === fields.width || event.target === fields.height) renderSize();
    warn();
    if (event.target !== $('model') && event.target !== $('size')) save();
  });
  $('tiling').addEventListener('change', save);
  panel.addEventListener('invalid', () => { panel.open = true; }, true);

  return {
    setModels(list) {
      const previous = $('model').value;
      models = list;
      $('model').replaceChildren(...list.map(item => new Option(item.label, item.id)));
      if (list.some(item => item.id === previous)) $('model').value = previous;
      load();
    },
    show(visible) { panel.hidden = !visible; },
    setDisabled(busy) {
      for (const element of panel.querySelectorAll('input, select, button')) element.disabled = busy;
    },
    collect(overrides = []) {
      const values = read();
      for (const override of overrides) {
        if (!isObject(override)) continue;
        if (Number.isFinite(override.width)) values.width = override.width;
        if (Number.isFinite(override.height)) values.height = override.height;
        if (isObject(override.mflux)) Object.assign(values, override.mflux);
      }
      return { mfluxModel: current()?.id, ...values };
    },
  };
}

export function createWorkflowPicker(params, change) {
  const row = get('workflow-row');
  const select = get('workflow');
  const note = get('workflow-note');
  const settings = get('settings');
  const mflux = createMfluxPanel(note, change);
  const fields = [
    { key: 'steps', controlKey: 'stepControl', label: 'Steps', step: 1 },
    { key: 'cfg', controlKey: 'cfgControl', label: 'CFG', step: 0.01 },
  ].map(({ key, controlKey, label, step }) => {
    const fieldRow = document.createElement('div');
    const id = `workflow-${key}`;
    fieldRow.className = 'workflow-row';
    fieldRow.hidden = true;
    fieldRow.innerHTML = `
      <label for="${id}">${label}</label>
      <input id="${id}" type="number" step="${step}" aria-describedby="${id}-hint" required disabled>
      <small class="hint" id="${id}-hint"></small>`;
    const field = fieldRow.querySelector('input');
    const hint = fieldRow.querySelector('small');
    const values = new Map();
    field.addEventListener('input', () => {
      if (field.validity.valid) values.set(select.value, field.valueAsNumber);
    });
    return { key, controlKey, row: fieldRow, field, hint, values };
  });
  note.after(...fields.map(({ row: fieldRow }) => fieldRow));
  let config;

  function selected() {
    return config?.workflows?.find(item => item.id === select.value);
  }

  function render() {
    const preset = selected();
    settings.hidden = Boolean(config?.custom || preset);
    note.hidden = !config?.custom && !preset;
    note.textContent = config?.custom ? 'An imported workflow is in use; its own settings control generation.' : [
      preset?.description,
      preset?.missing.length ? (preset.engine === 'mflux' ? preset.missing.join('') : `ComfyUI is missing ${preset.missing.join(', ')}.`) : '',
    ].filter(Boolean).join('. ');
    mflux.show(preset?.engine === 'mflux' && !preset.missing.length);
    for (const { key, controlKey, row: fieldRow, field, hint, values } of fields) {
      const control = preset?.[controlKey];
      fieldRow.hidden = !control || Boolean(preset.missing.length);
      if (!control) continue;
      field.min = control.min;
      field.max = control.max;
      field.value = values.get(preset.id) ?? control.default;
      hint.textContent = control.hint ?? (key === 'steps' ? `Default ${control.default} steps.` : `Default ${control.default}.`);
    }
  }

  select.addEventListener('change', () => { render(); change(); });

  return {
    setConfig(next) {
      config = next;
      const previous = select.value;
      const options = (config.workflows || []).map(({ id, label }) => new Option(label, id));
      if (config.models?.length) options.unshift(new Option('Checkpoint generation', ''));
      select.replaceChildren(...options);
      select.value = options.some(option => option.value === previous)
        ? previous
        : (config.workflows?.find(item => !item.missing.length && item.engine !== 'mflux')?.id ?? options[0]?.value ?? '');
      row.hidden = !config.workflows?.length;
      if (!config.custom && config.models?.length) params.setConfig(config);
      const local = config.workflows?.find(item => item.engine === 'mflux');
      if (local) mflux.setModels(local.models);
      render();
    },
    setDisabled(busy) {
      select.disabled = busy;
      params.setDisabled(busy || !this.ready || Boolean(config?.custom || selected()));
      mflux.setDisabled(busy);
      for (const { row: fieldRow, field } of fields) field.disabled = busy || fieldRow.hidden;
    },
    get ready() {
      const preset = selected();
      return Boolean(config?.custom || (preset ? !preset.missing.length : config?.models?.length));
    },
    get preset() { return selected(); },
    get local() { return selected()?.engine === 'mflux'; },
    collect(overrides = []) {
      const preset = selected();
      if (!preset) return {};
      if (preset.engine === 'mflux') return { workflow: preset.id, ...mflux.collect(overrides) };
      const input = { workflow: preset.id };
      for (const { key, controlKey, field } of fields) {
        if (!preset[controlKey]) continue;
        input[key] = field.valueAsNumber;
        for (const override of overrides) {
          if (isObject(override?.base) && override.base[key] !== undefined) input[key] = override.base[key];
        }
      }
      return input;
    },
    describe(values) {
      if (selected()?.engine !== 'mflux') {
        return [selected()?.description, values.steps != null && `${values.steps} steps`, values.cfg != null && `CFG ${values.cfg}`]
          .filter(Boolean).join(' · ');
      }
      return [`${values.width} × ${values.height}`, `${values.steps} steps`, `Guidance ${values.guidance}`,
        values.stepCache > 0 && `cache ${values.stepCache}`].filter(Boolean).join(' · ');
    },
  };
}

export async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'The request failed.');
  return data;
}

export const postJson = (path, data) => api(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export const translatePrompts = prompts => postJson('/api/translate', { prompts }).then(data => data.prompts);

export const combine = (...parts) => parts.map(part => part?.trim().replace(/^[,\uff0c]+|[,\uff0c]+$/g, '')).filter(Boolean).join(', ');

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function waitForResult(id, { signal, timeout = 30 * 60 * 1000, onUpdate } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const result = await api(`/api/jobs/${encodeURIComponent(id)}`);
    if (result.state !== 'pending') return result;
    onUpdate?.(result);
    await sleep(1500);
  }
  throw new Error('No result yet. You can keep checking.');
}

export function imageFigure({ url, filename }, alt, onError) {
  const frame = document.createElement('figure');
  const image = new Image();
  image.loading = 'lazy';
  image.src = url;
  image.alt = alt;
  if (onError) image.addEventListener('error', onError);
  const download = document.createElement('a');
  download.className = 'download';
  download.href = url;
  download.download = filename;
  download.textContent = 'Download';
  frame.append(image, download);
  return frame;
}

export function addTags(field, tags) {
  const existing = new Set(field.value.split(',').map(tag => tag.trim()).filter(Boolean));
  const missing = tags.split(',').map(tag => tag.trim()).filter(tag => tag && !existing.has(tag));
  if (missing.length) field.value = [...missing, field.value.trim()].filter(Boolean).join(', ');
}

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function deepMerge(target, ...sources) {
  for (const source of sources) {
    if (!isObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      if (isObject(value)) target[key] = deepMerge(isObject(target[key]) ? target[key] : {}, value);
      else if (value !== undefined) target[key] = value;
    }
  }
  return target;
}

export const slug = (text, fallback = 'item') => String(text || '').trim().replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 40) || fallback;
