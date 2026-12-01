import { get, api, translatePrompts, combine, waitForResult, imageFigure, addTags } from './common.js';
import { createParams } from './params.js';

const form = document.querySelector('form');
const generate = form.querySelector('.generate');
const connection = get('connection');
const reconnect = get('reconnect');
const message = get('message');
const job = get('job');
const results = get('results');
let ready = false;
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
  savedPrompts.replaceChildren(new Option('選擇收藏', ''), ...library.map(item => new Option(item.name, item.id)));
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
  generate.disabled = translating || active || (!ready && !pendingId);
  generate.textContent = active ? '等待 ComfyUI' : pendingId ? '繼續檢查結果' : '生成圖片';
  translateButton.disabled = active || translating;
  reconnect.disabled = active;
  params.setDisabled(custom || !ready || active);
}

async function connect() {
  ready = false;
  reconnect.hidden = true;
  connection.textContent = '正在連線至 ComfyUI';
  updateButton();
  showError();
  try {
    const config = await api('/api/config');
    custom = config.custom;
    negativeEnabled = config.negativeEnabled ?? !custom;
    get('negative-fields').hidden = !negativeEnabled;
    get('settings').hidden = custom;
    get('workflow-note').hidden = !custom;
    if (!custom) params.setConfig(config);
    ready = custom || Boolean(config.models?.length);
    connection.textContent = custom ? '已連線 · 自訂工作流' : 'ComfyUI 已連線';
    if (!ready) {
      reconnect.hidden = false;
      showError('找不到 checkpoint。請先在 ComfyUI 安裝相容模型，或設定自訂 API 工作流。');
    }
  } catch (error) {
    connection.textContent = 'ComfyUI 未連線';
    reconnect.hidden = false;
    showError(error.message);
  } finally {
    updateButton();
  }
}

function displayImages(images) {
  results.replaceChildren(...images.map((image, index) => imageFigure(image, `生成結果 ${index + 1}`,
    () => showError('預覽載入失敗，請確認 ComfyUI 仍能存取輸出圖片。'))));
}

reconnect.addEventListener('click', connect);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (active || translating || (!ready && !pendingId)) return;
  active = true;
  updateButton();
  showError();
  job.textContent = '正在送出';
  try {
    if (!pendingId) {
      const original = readPrompts();
      const prompts = negativeEnabled ? original : original.slice(0, 2);
      if (!prompts[0].trim() && !prompts[1].trim()) throw new Error('請輸入正面提示詞或正面前綴。');
      if (autoTranslate.checked) job.textContent = '正在本機翻譯';
      const [prefix, positive, negativePrefix, negative] = autoTranslate.checked
        ? await translatePrompts(prompts) : prompts;
      const input = { prompt: combine(prefix, positive) };
      if (negativeEnabled) input.negative = combine(negativePrefix, negative);
      job.textContent = '正在送出';
      if (!custom) Object.assign(input, params.collect());
      const data = await api('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      pendingId = data.id;
      job.dataset.seed = data.seed ?? '';
    }
    job.textContent = '等待生成結果';
    const result = await waitForResult(pendingId);
    pendingId = undefined;
    if (result.state === 'failed') throw new Error(result.message);
    if (!result.images.length) throw new Error('工作流已完成，但沒有輸出圖片。請確認有 Save Image 或 Preview Image 節點。');
    displayImages(result.images);
    job.textContent = `已完成 · ${result.images.length} 張${job.dataset.seed ? ` · Seed ${job.dataset.seed}` : ''}`;
  } catch (error) {
    job.textContent = pendingId ? '結果檢查暫停' : '生成失敗';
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
  promptStatus('無法讀取瀏覽器的提示詞收藏。');
}
renderLibrary();
savedPrompts.addEventListener('change', () => renderLibrary(savedPrompts.value));
get('save-prompt').addEventListener('click', () => {
  const name = get('preset-name').value.trim();
  const values = readPrompts();
  if (!name || !values.some(value => value.trim())) return promptStatus('請輸入收藏名稱和至少一個提示詞欄位。');
  const id = crypto.randomUUID();
  try {
    saveLibrary([...library, { id, name, values }], id);
    promptStatus(`已儲存「${name}」。`);
  } catch {
    promptStatus('瀏覽器無法儲存這筆收藏。');
  }
});
get('load-prompt').addEventListener('click', () => {
  const item = library.find(entry => entry.id === savedPrompts.value);
  if (!item) return;
  writePrompts(item.values);
  get('preset-name').value = item.name;
  promptStatus(`已載入「${item.name}」。`);
});
get('delete-prompt').addEventListener('click', () => {
  const item = library.find(entry => entry.id === savedPrompts.value);
  if (!item || !confirm(`刪除「${item.name}」？`)) return;
  try {
    saveLibrary(library.filter(entry => entry.id !== item.id));
    promptStatus(`已刪除「${item.name}」。`);
  } catch {
    promptStatus('瀏覽器無法儲存此次刪除。');
  }
});
autoTranslate.addEventListener('change', () => {
  try {
    localStorage.setItem('magicimage.auto-translate', String(autoTranslate.checked));
  } catch {
    promptStatus('目前無法保存自動翻譯偏好。');
  }
});
translateButton.addEventListener('click', async () => {
  const original = readPrompts();
  translating = true;
  updateButton();
  promptStatus('正在本機翻譯…');
  try {
    const translated = await translatePrompts(negativeEnabled ? original : original.slice(0, 2));
    let skipped = false;
    translated.forEach((value, index) => {
      const field = get(promptFields[index]);
      if (field.value !== original[index]) skipped = true;
      else field.value = value;
    });
    promptStatus(skipped ? '已翻譯其餘欄位，保留翻譯時編輯過的內容。' : '已填入英文翻譯。');
  } catch (error) {
    promptStatus(error.message);
  } finally {
    translating = false;
    updateButton();
  }
});

connect();
