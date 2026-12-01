import { get, api, postJson, translatePrompts, combine, waitForResult, imageFigure, addTags, slug } from './common.js';
import { createParams, describe } from './params.js';
import { readSource, groups, expand } from './sources.js';

const form = document.querySelector('form');
const generate = form.querySelector('.generate');
const connection = get('connection');
const reconnect = get('reconnect');
const message = get('message');
const status = get('job');
const results = get('results');
const progress = get('progress');
const stopButton = get('stop');
const sourceView = get('source');
const draftKey = 'magicimage.batch-draft.v2';
const maxJobs = 500;
let ready = false;
let custom = false;
let negativeEnabled = true;
let run = null;
let source = null;

const params = createParams(get('settings'), {
  onTags(tags) {
    get('global-prefix').open = true;
    addTags(get('positive-prefix'), tags.positive);
    if (negativeEnabled) addTags(get('negative-prefix'), tags.negative);
  },
});

function showError(text = '') {
  message.textContent = text;
  message.hidden = !text;
}

function updateButtons() {
  const busy = Boolean(run);
  generate.disabled = busy || !ready || !source?.entries.some(entry => entry.enabled);
  generate.textContent = busy ? '批量生成中…' : '開始批量生成';
  stopButton.hidden = !busy;
  reconnect.disabled = busy;
  get('clear-results').hidden = busy || !results.querySelector('.job-card');
  params.setDisabled(custom || !ready || busy);
  for (const id of ['pick-folder', 'pick-files', 'clear', 'positive-prefix', 'negative-prefix', 'folder', 'auto-translate']) get(id).disabled = busy;
  for (const box of sourceView.querySelectorAll('input')) box.disabled = busy;
}

async function connect() {
  ready = false;
  reconnect.hidden = true;
  connection.textContent = '正在連線至 ComfyUI';
  updateButtons();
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
      showError('找不到 checkpoint。請先在 ComfyUI 安裝相容模型。');
    }
  } catch (error) {
    connection.textContent = 'ComfyUI 未連線';
    reconnect.hidden = false;
    showError(error.message);
  } finally {
    updateButtons();
  }
}

/* ---------- 來源顯示 ---------- */

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function preview(label, value) {
  if (!value) return null;
  return element('div', { className: 'prompt-preview' }, element('b', { textContent: label }), element('span', { textContent: value }));
}

function jobCount(entry) {
  return entry.variants.reduce((sum, variant) => sum + (variant.count ?? entry.count), 0);
}

function renderSource() {
  if (!source) {
    sourceView.replaceChildren();
    get('source-info').textContent = '尚未選擇資料夾。可以先試專案裡的 examples/elf-kingdom。';
    get('load-errors').hidden = true;
    return updateButtons();
  }
  const list = groups(source);
  const enabled = source.entries.filter(entry => entry.enabled);
  const total = enabled.reduce((sum, entry) => sum + jobCount(entry), 0);
  get('source-info').textContent = `${source.root || '已選檔案'} · ${list.length} 類 · ${source.entries.length} 個項目 · 已勾選 ${enabled.length} 個，共 ${total} 個任務`;
  const errors = get('load-errors');
  errors.replaceChildren(...source.errors.map(text => element('li', { textContent: text })));
  errors.hidden = !source.errors.length;

  sourceView.replaceChildren(...list.map(group => {
    const allOn = group.entries.every(entry => entry.enabled);
    const box = element('input', { type: 'checkbox', checked: allOn, indeterminate: !allOn && group.entries.some(entry => entry.enabled), title: '全選這一類' });
    box.addEventListener('change', () => { group.entries.forEach(entry => { entry.enabled = box.checked; }); saveDraft(); renderSource(); });
    const shared = group.chain.filter(item => item.positive || item.negative);
    const details = element('details', { className: 'group', open: true },
      element('summary', {}, element('span', { textContent: group.label }), element('span', { className: 'chip', textContent: `${group.entries.length} 項` })),
      shared.length ? element('div', { className: 'shared' },
        element('small', { className: 'muted', textContent: '共用前綴（來自 _shared.json）' }),
        preview('正面', shared.map(item => item.positive).filter(Boolean).join(', ')),
        preview('負面', shared.map(item => item.negative).filter(Boolean).join(', '))) : null,
      ...group.entries.map(entry => {
        const check = element('input', { type: 'checkbox', checked: entry.enabled });
        check.addEventListener('change', () => { entry.enabled = check.checked; saveDraft(); renderSource(); });
        const variants = entry.variants.filter(variant => variant.name);
        return element('div', { className: 'entry' }, check, element('details', {},
          element('summary', {}, element('span', { textContent: entry.name }), element('small', { className: 'muted', textContent: `${jobCount(entry)} 張` })),
          element('small', { className: 'muted path', textContent: entry.path }),
          preview('正面', entry.positive), preview('負面', entry.negative),
          ...variants.map(variant => preview(`變化：${variant.name}`, variant.positive)),
          Object.keys(entry.overrides).length ? preview('參數覆寫', JSON.stringify(entry.overrides)) : null));
      }));
    return element('div', { className: 'group-wrap' }, box, details);
  }));
  updateButtons();
}

async function load(files) {
  showError();
  if (!files.length) return;
  try {
    const next = await readSource(files);
    if (!next.entries.length) {
      source = next.errors.length ? next : source;
      if (source === next) renderSource();
      return showError(next.fileCount ? '沒有讀到可用的提示詞項目，請確認 JSON 有 positive 欄位。' : '這個資料夾裡沒有 .json 檔。');
    }
    source = next;
    if (!get('folder').value.trim() && source.root) get('folder').placeholder = `${source.root}-日期時間`;
    saveDraft();
    renderSource();
  } catch (error) {
    showError(`讀取失敗：${error.message}`);
  }
}

const stateLabels = { waiting: '等待送出', queued: '已排入佇列', running: '生成中', done: '完成', failed: '失敗', cancelled: '已取消' };

function renderCard(job) {
  const card = document.createElement('article');
  card.className = 'job-card';
  const head = document.createElement('header');
  const title = document.createElement('strong');
  title.textContent = job.title;
  const group = document.createElement('span');
  group.className = 'chip group';
  group.textContent = job.group.label;
  const chip = document.createElement('span');
  chip.className = 'chip';
  const seed = document.createElement('small');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = '重試';
  retry.hidden = true;
  retry.addEventListener('click', () => retryJob(job));
  head.append(group, title, chip, seed, retry);
  const text = document.createElement('p');
  text.className = 'job-prompt';
  text.textContent = job.prompt;
  text.title = [job.prompt, job.negative && `負面：${job.negative}`].filter(Boolean).join('\n\n');
  const meta = document.createElement('small');
  meta.className = 'muted';
  meta.textContent = job.summary;
  const error = document.createElement('p');
  error.className = 'job-error';
  error.hidden = true;
  const images = document.createElement('div');
  images.className = 'job-images';
  card.append(head, text, meta, error, images);
  job.ui = { card, chip, seed, retry, error, images };
  setState(job, 'waiting');
  return card;
}

function setState(job, state, detail = '') {
  job.state = state;
  job.ui.chip.textContent = stateLabels[state];
  job.ui.chip.dataset.state = state;
  job.ui.card.dataset.state = state;
  job.ui.seed.textContent = job.usedSeed !== undefined ? `Seed ${job.usedSeed}` : '';
  job.ui.error.textContent = detail;
  job.ui.error.hidden = !detail;
  job.ui.retry.hidden = !(state === 'failed' || state === 'cancelled') || Boolean(run);
  if (run) {
    const finished = run.jobs.filter(item => ['done', 'failed', 'cancelled'].includes(item.state)).length;
    progress.max = run.jobs.length;
    progress.value = finished;
    status.textContent = `${finished} / ${run.jobs.length} 完成`;
  }
}

function requestBody(job) {
  const body = { prompt: job.prompt };
  if (negativeEnabled) body.negative = job.negative;
  if (!custom) {
    Object.assign(body, job.params, { filenamePrefix: job.folder });
    if (job.seed !== undefined) body.seed = job.seed;
  }
  return body;
}

async function submit(job, signal) {
  try {
    const data = await postJson('/api/generate', requestBody(job));
    job.id = data.id;
    job.usedSeed = data.seed;
    if (signal.aborted) {
      setState(job, 'cancelled');
      return postJson('/api/cancel', { ids: [job.id] }).catch(() => {});
    }
    setState(job, 'queued');
  } catch (error) {
    setState(job, 'failed', error.message);
  }
}

async function collect(job, signal) {
  if (!job.id || job.state !== 'queued') return;
  setState(job, 'running');
  try {
    const result = await waitForResult(job.id, { signal, timeout: 60 * 60 * 1000 });
    if (result.state === 'failed') return setState(job, 'failed', result.message);
    if (!result.images.length) return setState(job, 'failed', '工作流已完成，但沒有輸出圖片。');
    job.ui.images.replaceChildren(...result.images.map((image, index) => imageFigure(image, `${job.title} 結果 ${index + 1}`)));
    setState(job, 'done');
  } catch (error) {
    if (error.name === 'AbortError') return;
    setState(job, 'failed', error.message);
  }
}

async function execute(jobs) {
  const controller = new AbortController();
  run = { jobs, controller };
  progress.hidden = false;
  updateButtons();
  showError();
  try {
    for (const job of jobs) {
      if (controller.signal.aborted) break;
      await submit(job, controller.signal);
    }
    for (const job of jobs) {
      if (controller.signal.aborted) break;
      await collect(job, controller.signal);
    }
  } finally {
    const failed = jobs.filter(job => job.state === 'failed').length;
    const done = jobs.filter(job => job.state === 'done').length;
    run = null;
    for (const job of jobs) setState(job, job.state, job.ui.error.textContent);
    status.textContent = `完成 ${done} 個${failed ? ` · 失敗 ${failed} 個` : ''}${controller.signal.aborted ? ' · 已停止' : ''}`;
    updateButtons();
  }
}

function retryJob(job) {
  if (run) return;
  job.id = undefined;
  job.usedSeed = undefined;
  job.ui.images.replaceChildren();
  execute([job]);
}

stopButton.addEventListener('click', async () => {
  if (!run) return;
  run.controller.abort();
  const pending = run.jobs.filter(job => ['waiting', 'queued', 'running'].includes(job.state));
  const ids = pending.map(job => job.id).filter(Boolean);
  for (const job of pending) setState(job, 'cancelled');
  if (ids.length) {
    try { await postJson('/api/cancel', { ids }); } catch (error) { showError(`取消 ComfyUI 佇列時發生錯誤：${error.message}`); }
  }
});

function runFolder() {
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const name = get('folder').value.trim();
  return name ? slug(name, 'batch') : `${slug(source?.root, 'batch')}-${stamp}`;
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (run || !ready || !source) return;
  if (!form.reportValidity()) return;
  showError();
  const planned = expand(source);
  if (!planned.length) return showError('請至少勾選一個項目。');
  if (planned.length > maxJobs) return showError(`一次最多 ${maxJobs} 個任務，目前 ${planned.length} 個，請少勾一些項目。`);

  let globalPositive = get('positive-prefix').value;
  let globalNegative = negativeEnabled ? get('negative-prefix').value : '';
  let translate = value => value;
  if (get('auto-translate').checked) {
    status.textContent = '正在本機翻譯';
    generate.disabled = true;
    try {
      const texts = [...new Set([globalPositive, globalNegative, ...planned.flatMap(job => [...job.positiveParts, ...job.negativeParts])].filter(Boolean))];
      const translated = new Map();
      for (let start = 0; start < texts.length; start += 100) {
        const chunk = texts.slice(start, start + 100);
        (await translatePrompts(chunk)).forEach((value, index) => translated.set(chunk[index], value));
      }
      translate = value => translated.get(value) ?? value;
    } catch (error) {
      status.textContent = '';
      updateButtons();
      return showError(error.message);
    }
  }
  globalPositive = translate(globalPositive);
  globalNegative = translate(globalNegative);

  const baseSeed = custom ? undefined : params.collect().seed;
  const folder = runFolder();
  const jobs = planned.map(item => {
    const jobParams = custom ? {} : params.collect(item.overrides);
    delete jobParams.seed;
    const seed = item.seed ?? (baseSeed === undefined ? undefined : baseSeed + item.index);
    return {
      group: item.group,
      title: [item.entry.name, item.variant, item.count > 1 && `#${item.index + 1}`].filter(Boolean).join(' · '),
      prompt: combine(globalPositive, ...item.positiveParts.map(translate)),
      negative: combine(globalNegative, ...item.negativeParts.map(translate)),
      params: jobParams, seed,
      summary: custom ? '' : describe(jobParams),
      folder: `MagicImage/${folder}/${slug(item.group.key.replace(/\//g, '-'), 'group')}/${slug([item.entry.name, item.variant].filter(Boolean).join('-'))}`,
    };
  });
  results.replaceChildren(...jobs.map(renderCard));
  if (!custom) {
    results.prepend(element('p', { className: 'muted run-info', textContent: `${params.model} · ${params.profileLabel} · 共 ${jobs.length} 個任務 · 存到 ComfyUI output/MagicImage/${folder}/<類型>/<名稱>` }));
  }
  await execute(jobs);
});

get('clear-results').addEventListener('click', () => {
  results.replaceChildren(element('div', { className: 'empty', innerHTML: '<span aria-hidden="true">▧</span><p>每個項目的結果會依序顯示在這裡</p>' }));
  progress.hidden = true;
  status.textContent = '';
  updateButtons();
});

for (const id of ['pick-folder', 'pick-files']) {
  get(id).addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    await load(files);
  });
}

get('clear').addEventListener('click', () => {
  if (source && !confirm('清除已讀取的提示詞？')) return;
  source = null;
  saveDraft();
  renderSource();
});

const draftFields = ['positive-prefix', 'negative-prefix', 'folder'];
function saveDraft() {
  try {
    const draft = Object.fromEntries(draftFields.map(id => [id, get(id).value]));
    draft.translate = get('auto-translate').checked;
    draft.source = source;
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch { /* 太大或無法儲存時忽略，重新整理後需要再選一次資料夾 */ }
}
try {
  const draft = JSON.parse(localStorage.getItem(draftKey) || '{}');
  for (const id of draftFields) if (typeof draft?.[id] === 'string') get(id).value = draft[id];
  get('auto-translate').checked = draft?.translate === true;
  if (draft?.source?.entries?.length) source = draft.source;
} catch { /* 忽略損壞的草稿 */ }

for (const id of draftFields) get(id).addEventListener('input', saveDraft);
get('auto-translate').addEventListener('change', saveDraft);
reconnect.addEventListener('click', connect);
window.addEventListener('beforeunload', event => { if (run) event.preventDefault(); });

renderSource();
connect();
