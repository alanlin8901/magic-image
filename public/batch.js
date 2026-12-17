import { get, api, postJson, translatePrompts, combine, waitForResult, imageFigure, addTags, slug, createWorkflowPicker } from './common.js';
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
let connected = false;
let custom = false;
let negativeEnabled = true;
let run = null;
let preparing = false;
let source = null;

const params = createParams(get('settings'), {
  onTags(tags) {
    get('global-prefix').open = true;
    addTags(get('positive-prefix'), tags.positive);
    if (negativeEnabled) addTags(get('negative-prefix'), tags.negative);
  },
});
const picker = createWorkflowPicker(params, updateButtons);

function showError(text = '') {
  message.textContent = text;
  message.hidden = !text;
}

function updateButtons() {
  const busy = preparing || Boolean(run);
  generate.disabled = busy || !connected || !picker.ready || !source?.entries.some(entry => entry.enabled);
  generate.textContent = preparing ? 'Preparing…' : run ? 'Running batch…' : 'Start batch';
  stopButton.hidden = !run;
  reconnect.disabled = busy;
  get('clear-results').hidden = busy || !results.querySelector('.job-card');
  picker.setDisabled(!connected || busy);
  for (const id of ['pick-folder', 'pick-files', 'clear', 'positive-prefix', 'negative-prefix', 'folder', 'auto-translate']) get(id).disabled = busy;
  for (const box of sourceView.querySelectorAll('input')) box.disabled = busy;
}

async function connect() {
  connected = false;
  reconnect.hidden = true;
  connection.textContent = 'Connecting to ComfyUI';
  updateButtons();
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
      showError('No checkpoint found. Install a compatible model in ComfyUI first.');
    }
  } catch (error) {
    connection.textContent = 'ComfyUI offline';
    reconnect.hidden = false;
    showError(error.message);
  } finally {
    updateButtons();
  }
}

/* ---------- Source display ---------- */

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
    get('source-info').textContent = 'No folder chosen yet. Try examples/elf-kingdom in this project.';
    get('load-errors').hidden = true;
    return updateButtons();
  }
  const list = groups(source);
  const enabled = source.entries.filter(entry => entry.enabled);
  const total = enabled.reduce((sum, entry) => sum + jobCount(entry), 0);
  get('source-info').textContent = `${source.root || 'Selected files'} · ${list.length} types · ${source.entries.length} items · ${enabled.length} selected, ${total} jobs`;
  const errors = get('load-errors');
  errors.replaceChildren(...source.errors.map(text => element('li', { textContent: text })));
  errors.hidden = !source.errors.length;

  sourceView.replaceChildren(...list.map(group => {
    const allOn = group.entries.every(entry => entry.enabled);
    const box = element('input', { type: 'checkbox', checked: allOn, indeterminate: !allOn && group.entries.some(entry => entry.enabled), title: 'Select all in this type' });
    box.addEventListener('change', () => { group.entries.forEach(entry => { entry.enabled = box.checked; }); saveDraft(); renderSource(); });
    const shared = group.chain.filter(item => item.positive || item.negative);
    const details = element('details', { className: 'group', open: true },
      element('summary', {}, element('span', { textContent: group.label }), element('span', { className: 'chip', textContent: `${group.entries.length} items` })),
      shared.length ? element('div', { className: 'shared' },
        element('small', { className: 'muted', textContent: 'Shared prefix (from _shared.json)' }),
        preview('Positive', shared.map(item => item.positive).filter(Boolean).join(', ')),
        preview('Negative', shared.map(item => item.negative).filter(Boolean).join(', '))) : null,
      ...group.entries.map(entry => {
        const check = element('input', { type: 'checkbox', checked: entry.enabled });
        check.addEventListener('change', () => { entry.enabled = check.checked; saveDraft(); renderSource(); });
        const variants = entry.variants.filter(variant => variant.name);
        return element('div', { className: 'entry' }, check, element('details', {},
          element('summary', {}, element('span', { textContent: entry.name }), element('small', { className: 'muted', textContent: `${jobCount(entry)} images` })),
          element('small', { className: 'muted path', textContent: entry.path }),
          preview('Positive', entry.positive), preview('Negative', entry.negative),
          ...variants.map(variant => preview(`Variant: ${variant.name}`, variant.positive)),
          Object.keys(entry.overrides).length ? preview('Overrides', JSON.stringify(entry.overrides)) : null));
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
      return showError(next.fileCount ? 'No usable prompt items were found. Make sure the JSON files have a positive field.' : 'This folder has no .json files.');
    }
    source = next;
    if (!get('folder').value.trim() && source.root) get('folder').placeholder = `${source.root}-date-time`;
    saveDraft();
    renderSource();
  } catch (error) {
    showError(`Could not read the files: ${error.message}`);
  }
}

const stateLabels = { waiting: 'Waiting', queued: 'Queued', running: 'Generating', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };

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
  retry.textContent = 'Retry';
  retry.hidden = true;
  retry.addEventListener('click', () => retryJob(job));
  head.append(group, title, chip, seed, retry);
  const text = document.createElement('p');
  text.className = 'job-prompt';
  text.textContent = job.prompt;
  text.title = [job.prompt, job.negative && `Negative: ${job.negative}`].filter(Boolean).join('\n\n');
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
    status.textContent = `${finished} / ${run.jobs.length} done`;
  }
}

function requestBody(job) {
  const body = { prompt: job.prompt };
  if (job.negative !== undefined) body.negative = job.negative;
  if (!job.custom) {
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
    const result = await waitForResult(job.id, {
      signal, timeout: 60 * 60 * 1000,
      onUpdate: ({ detail }) => { if (detail && job.state === 'running') job.ui.chip.textContent = detail; },
    });
    if (result.state === 'failed') return setState(job, 'failed', result.message);
    if (!result.images.length) return setState(job, 'failed', 'The workflow finished without any output image.');
    job.ui.images.replaceChildren(...result.images.map((image, index) => imageFigure(image, `${job.title} result ${index + 1}`)));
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
    status.textContent = `${done} done${failed ? ` · ${failed} failed` : ''}${controller.signal.aborted ? ' · stopped' : ''}`;
    updateButtons();
  }
}

function retryJob(job) {
  if (run || preparing) return;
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
    try { await postJson('/api/cancel', { ids }); } catch (error) { showError(`Error while cancelling the ComfyUI queue: ${error.message}`); }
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
  if (run || preparing || !connected || !picker.ready || !source) return;
  if (!form.reportValidity()) return;
  showError();
  const planned = expand(source);
  if (!planned.length) return showError('Select at least one item.');
  if (planned.length > maxJobs) return showError(`At most ${maxJobs} jobs per run; ${planned.length} are selected. Select fewer items.`);

  let globalPositive = get('positive-prefix').value;
  let globalNegative = negativeEnabled ? get('negative-prefix').value : '';
  let translate = value => value;
  const preset = picker.preset;
  let poseImage;
  preparing = true;
  updateButtons();
  try {
    if (get('auto-translate').checked) {
      status.textContent = 'Translating locally';
      const texts = [...new Set([globalPositive, globalNegative, ...planned.flatMap(job => [...job.positiveParts, ...job.negativeParts])].filter(Boolean))];
      const translated = new Map();
      for (let start = 0; start < texts.length; start += 100) {
        const chunk = texts.slice(start, start + 100);
        (await translatePrompts(chunk)).forEach((value, index) => translated.set(chunk[index], value));
      }
      translate = value => translated.get(value) ?? value;
    }
    if (!custom && !preset) poseImage = await params.uploadPose();
  } catch (error) {
    status.textContent = '';
    return showError(error.message);
  } finally {
    preparing = false;
    updateButtons();
  }
  globalPositive = translate(globalPositive);
  globalNegative = translate(globalNegative);

  const baseSeed = picker.local ? picker.collect().seed : custom || preset ? undefined : params.collect().seed;
  const folder = runFolder();
  const jobs = planned.map(item => {
    const jobParams = preset ? picker.collect(item.overrides) : custom ? {} : { ...params.collect(item.overrides), poseImage };
    delete jobParams.seed;
    const seed = item.seed ?? (baseSeed === undefined ? undefined : baseSeed + item.index);
    return {
      group: item.group,
      title: [item.entry.name, item.variant, item.count > 1 && `#${item.index + 1}`].filter(Boolean).join(' · '),
      prompt: combine(globalPositive, ...item.positiveParts.map(translate)),
      negative: negativeEnabled ? combine(globalNegative, ...item.negativeParts.map(translate)) : undefined,
      params: jobParams, seed, custom,
      summary: preset ? picker.describe(jobParams) : custom ? '' : describe(jobParams),
      folder: `MagicImage/${folder}/${slug(item.group.key.replace(/\//g, '-'), 'group')}/${slug([item.entry.name, item.variant].filter(Boolean).join('-'))}`,
    };
  });
  results.replaceChildren(...jobs.map(renderCard));
  if (!custom) {
    const label = preset?.label ?? `${params.model} · ${params.profileLabel}`;
    const where = picker.local ? `~/mflux/outputs/MagicImage/${folder}` : `ComfyUI output/MagicImage/${folder}`;
    results.prepend(element('p', { className: 'muted run-info', textContent: `${label} · ${jobs.length} jobs · saved to ${where}/<type>/<name>` }));
  }
  await execute(jobs);
});

get('clear-results').addEventListener('click', () => {
  results.replaceChildren(element('div', { className: 'empty', innerHTML: '<span aria-hidden="true">▧</span><p>Results for each item appear here in order</p>' }));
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
  if (source && !confirm('Clear the loaded prompts?')) return;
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
  } catch { /* Ignore when too large or not storable; the folder must be chosen again after a reload */ }
}
try {
  const draft = JSON.parse(localStorage.getItem(draftKey) || '{}');
  for (const id of draftFields) if (typeof draft?.[id] === 'string') get(id).value = draft[id];
  get('auto-translate').checked = draft?.translate === true;
  if (draft?.source?.entries?.length) source = draft.source;
} catch { /* Ignore a corrupt draft */ }

for (const id of draftFields) get(id).addEventListener('input', saveDraft);
get('auto-translate').addEventListener('change', saveDraft);
reconnect.addEventListener('click', connect);
window.addEventListener('beforeunload', event => { if (run) event.preventDefault(); });

renderSource();
connect();
