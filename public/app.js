import { get, api, translatePrompts, combine, waitForResult, imageFigure, addTags, createWorkflowPicker } from './common.js';
import { createParams } from './params.js';

const form = document.querySelector('form');
const generate = form.querySelector('.generate');
const connection = get('connection');
const reconnect = get('reconnect');
const message = get('message');
const job = get('job');
const results = get('results');
let connected = false;
let active = false;
let pendingId;
let custom = false;
let negativeEnabled = true;
const params = createParams(get('settings'), {
  onTags(tags) {
    addTags(get('positive-prefix'), tags.positive);
    if (negativeEnabled) addTags(get('negative-prefix'), tags.negative);
  },
});
const picker = createWorkflowPicker(params, updateButton);

const promptFields = ['positive-prefix', 'prompt', 'negative-prefix', 'negative'];
const savedPrompts = get('saved-prompts');
const autoTranslate = get('auto-translate');
const translateButton = get('translate');
const storageKey = 'magicimage.prompt-library.v1';
let translating = false;
let library = [];

function promptStatus(text) {
  const status = get('prompt-status');
  status.textContent = text;
  status.hidden = !text;
}

function readPrompts() {
  return promptFields.map(id => get(id).value);
}

function writePrompts(values) {
  promptFields.forEach((id, index) => { get(id).value = values[index]; });
}

function renderLibrary(selected = '') {
  savedPrompts.replaceChildren(new Option('Choose a saved prompt', ''), ...library.map(item => new Option(item.name, item.id)));
  savedPrompts.value = selected;
  get('load-prompt').disabled = !savedPrompts.value;
  get('delete-prompt').disabled = !savedPrompts.value;
}

function saveLibrary(next, selected) {
  localStorage.setItem(storageKey, JSON.stringify(next));
  library = next;
  renderLibrary(selected);
}

function showError(text = '') {
  message.textContent = text;
  message.hidden = !text;
}

function updateButton() {
  generate.disabled = translating || active || ((!connected || !picker.ready) && !pendingId);
  generate.textContent = active ? (picker.local ? 'Waiting for mflux' : 'Waiting for ComfyUI') : pendingId ? 'Check result again' : 'Generate';
  translateButton.disabled = active || translating;
  reconnect.disabled = active;
  picker.setDisabled(!connected || active);
}

async function connect() {
  connected = false;
  reconnect.hidden = true;
  connection.textContent = 'Connecting to ComfyUI';
  updateButton();
  showError();
  try {
    const config = await api('/api/config');
    custom = config.custom;
    negativeEnabled = config.negativeEnabled ?? !custom;
    get('negative-fields').hidden = !negativeEnabled;
    picker.setConfig(config);
    connected = true;
    connection.textContent = custom ? 'Connected · custom workflow' : config.comfyOffline ? 'ComfyUI offline · mflux local generation available' : 'ComfyUI connected';
    if (config.comfyOffline) reconnect.hidden = false;
    else reconnect.hidden = Boolean(picker.ready && !config.workflows?.some(item => item.missing.length));
    if (!picker.ready && !picker.preset) {
      showError('No checkpoint found. Install a compatible model in ComfyUI, or set up a custom API workflow.');
    }
  } catch (error) {
    connection.textContent = 'ComfyUI offline';
    reconnect.hidden = false;
    showError(error.message);
  } finally {
    updateButton();
  }
}

function displayImages(images) {
  results.replaceChildren(...images.map((image, index) => imageFigure(image, `Result ${index + 1}`,
    () => showError('The preview failed to load. Check that ComfyUI can still serve the output image.'))));
}

reconnect.addEventListener('click', connect);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (active || translating || ((!connected || !picker.ready) && !pendingId)) return;
  active = true;
  updateButton();
  showError();
  job.textContent = 'Submitting';
  try {
    if (!pendingId) {
      const original = readPrompts();
      const prompts = negativeEnabled ? original : original.slice(0, 2);
      if (!prompts[0].trim() && !prompts[1].trim()) throw new Error('Enter a positive prompt or a positive prefix.');
      if (autoTranslate.checked) job.textContent = 'Translating locally';
      const [prefix, positive, negativePrefix, negative] = autoTranslate.checked
        ? await translatePrompts(prompts) : prompts;
      const input = { prompt: combine(prefix, positive) };
      if (negativeEnabled) input.negative = combine(negativePrefix, negative);
      job.textContent = 'Submitting';
      if (picker.preset) Object.assign(input, picker.collect());
      else if (!custom) Object.assign(input, params.collect(), { poseImage: await params.uploadPose() });
      const data = await api('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      pendingId = data.id;
      job.dataset.seed = data.seed ?? '';
    }
    job.textContent = 'Waiting for the result';
    const result = await waitForResult(pendingId, {
      timeout: 60 * 60 * 1000,
      onUpdate: ({ detail }) => { if (detail) job.textContent = detail; },
    });
    pendingId = undefined;
    if (result.state === 'failed') throw new Error(result.message);
    if (!result.images.length) throw new Error('The workflow finished without any output image. Make sure it has a Save Image or Preview Image node.');
    displayImages(result.images);
    job.textContent = `Done · ${result.images.length} image${result.images.length === 1 ? '' : 's'}${job.dataset.seed ? ` · Seed ${job.dataset.seed}` : ''}`;
  } catch (error) {
    job.textContent = pendingId ? 'Result check paused' : 'Generation failed';
    showError(error.message);
  } finally {
    active = false;
    updateButton();
  }
});

try {
  const items = JSON.parse(localStorage.getItem(storageKey) || '[]');
  if (Array.isArray(items)) library = items.filter(item => typeof item?.id === 'string' &&
    typeof item.name === 'string' && Array.isArray(item.values) && item.values.length === 4 && item.values.every(text => typeof text === 'string'));
  autoTranslate.checked = localStorage.getItem('magicimage.auto-translate') === 'true';
} catch {
  promptStatus('Cannot read the saved prompts from the browser.');
}
renderLibrary();
savedPrompts.addEventListener('change', () => renderLibrary(savedPrompts.value));
get('save-prompt').addEventListener('click', () => {
  const name = get('preset-name').value.trim();
  const values = readPrompts();
  if (!name || !values.some(value => value.trim())) return promptStatus('Enter a name and at least one prompt field.');
  const id = crypto.randomUUID();
  try {
    saveLibrary([...library, { id, name, values }], id);
    promptStatus(`Saved "${name}".`);
  } catch {
    promptStatus('The browser could not save this prompt.');
  }
});
get('load-prompt').addEventListener('click', () => {
  const item = library.find(entry => entry.id === savedPrompts.value);
  if (!item) return;
  writePrompts(item.values);
  get('preset-name').value = item.name;
  promptStatus(`Loaded "${item.name}".`);
});
get('delete-prompt').addEventListener('click', () => {
  const item = library.find(entry => entry.id === savedPrompts.value);
  if (!item || !confirm(`Delete "${item.name}"?`)) return;
  try {
    saveLibrary(library.filter(entry => entry.id !== item.id));
    promptStatus(`Deleted "${item.name}".`);
  } catch {
    promptStatus('The browser could not save this deletion.');
  }
});
autoTranslate.addEventListener('change', () => {
  try {
    localStorage.setItem('magicimage.auto-translate', String(autoTranslate.checked));
  } catch {
    promptStatus('Cannot save the auto-translate preference right now.');
  }
});
translateButton.addEventListener('click', async () => {
  const original = readPrompts();
  translating = true;
  updateButton();
  promptStatus('Translating locally…');
  try {
    const translated = await translatePrompts(negativeEnabled ? original : original.slice(0, 2));
    let skipped = false;
    translated.forEach((value, index) => {
      const field = get(promptFields[index]);
      if (field.value !== original[index]) skipped = true;
      else field.value = value;
    });
    promptStatus(skipped ? 'Translated the other fields and kept the ones you edited during translation.' : 'Filled in the English translation.');
  } catch (error) {
    promptStatus(error.message);
  } finally {
    translating = false;
    updateButton();
  }
});

connect();
