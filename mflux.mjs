// Generates Qwen-Image 2.1 locally with mflux (Apple MLX), without ComfyUI.
// One long-lived Python worker loads the model once, runs queued jobs in order, and exits after an idle period to free memory.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep, dirname, basename } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const home = homedir();
const root = process.env.MFLUX_HOME || join(home, 'mflux');
const python = process.env.MFLUX_PYTHON || join(root, '.venv/bin/python');
const modelsDir = process.env.MFLUX_MODELS_DIR || join(root, 'models');
export const outputDir = resolve(process.env.MFLUX_OUTPUT_DIR || join(root, 'outputs'));
const idleMinutes = Number(process.env.MFLUX_IDLE_MINUTES ?? 10);
const script = fileURLToPath(new URL('./scripts/mflux_worker.py', import.meta.url));
const family = /^qwen-image-2\.1(-turbo)?$/;

// mflux models in the models folder whose base_model is in the Qwen-Image 2.1 family
export function listModels() {
  if (!existsSync(python) || !existsSync(modelsDir)) return [];
  return readdirSync(modelsDir).flatMap(name => {
    const path = join(modelsDir, name);
    try {
      if (!statSync(path).isDirectory()) return [];
      const info = JSON.parse(readFileSync(join(path, 'mflux_model.json'), 'utf8'));
      if (!family.test(info.base_model)) return [];
      const turbo = info.base_model.endsWith('-turbo');
      return [{
        id: name, path, baseModel: info.base_model, turbo,
        label: `${name}${info.quantize ? ` (${info.quantize}-bit)` : ''}`,
        sizeGb: info.size_gb,
        defaults: turbo ? { steps: 8, guidance: 1 } : { steps: 40, guidance: 4 },
      }];
    } catch {
      return [];
    }
  });
}

export function missingReason() {
  if (!existsSync(python)) return `Cannot find the mflux Python (${python}). Set it with MFLUX_PYTHON.`;
  if (!existsSync(modelsDir)) return `Cannot find the models folder (${modelsDir}). Set it with MFLUX_MODELS_DIR.`;
  return `${modelsDir} has no Qwen-Image 2.1 mflux model.`;
}

const jobs = new Map();
const queue = [];
let worker = null;
let dying = null; // A worker that is exiting. No new worker starts until it is gone, so two copies of the model never share memory
let idleTimer = null;

function trimJobs() {
  for (const [id, job] of jobs) {
    if (jobs.size <= 1000) break;
    if (['done', 'failed', 'cancelled'].includes(job.state)) jobs.delete(id);
  }
}

function outputPath(prefix) {
  const folder = join(outputDir, dirname(prefix));
  const name = basename(prefix);
  for (let index = 1; ; index++) {
    const file = join(folder, `${name}_${String(index).padStart(5, '0')}_.png`);
    if (![...jobs.values()].some(job => job.output === file) && !existsSync(file)) return file;
  }
}

function startWorker(model, vaeTiling) {
  const child = spawn(python, [script], {
    env: {
      ...process.env,
      MFLUX_MODEL_PATH: model.path,
      MFLUX_BASE_MODEL: model.baseModel,
      MFLUX_VAE_TILING: vaeTiling ? '1' : '0',
      HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1', PYTHONUNBUFFERED: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { child, model: model.id, vaeTiling, ready: false, running: null, log: '' };
  child.stdin.on('error', () => {});
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    state.log = (state.log + chunk).slice(-4000);
    const match = [...chunk.matchAll(/(\d+)\/(\d+) \[/g)].at(-1);
    if (match && state.running) state.running.progress = { step: Number(match[1]), total: Number(match[2]) };
  });
  createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === 'ready') {
      state.ready = true;
      for (const job of queue) if (job.model === state.model) job.loading = false;
      next();
    } else if (message.event === 'start' && state.running) {
      state.running.state = 'running';
    } else if ((message.event === 'done' || message.event === 'error') && state.running?.id === message.id) {
      const job = state.running;
      state.running = null;
      if (job.state !== 'cancelled') {
        Object.assign(job, message.event === 'done'
          ? { state: 'done', finishedAt: Date.now() }
          : { state: 'failed', message: `mflux failed to generate: ${message.message}` });
      }
      next();
    } else if (message.event === 'fatal') {
      state.fatal = message.message;
    }
  });
  child.on('exit', code => {
    if (worker === state) worker = null;
    if (dying === state) dying = null;
    const detail = state.fatal || state.log.trim().split('\n').filter(Boolean).at(-1) || `exit code ${code}`;
    if (state.running && state.running.state !== 'cancelled') {
      Object.assign(state.running, { state: 'failed', message: `mflux stopped during generation: ${detail}` });
    }
    if (!state.ready && !state.stopping) {
      // If the model fails to load, fail every queued job for that model instead of restarting forever
      for (const job of queue.splice(0)) {
        if (job.model === state.model) Object.assign(job, { state: 'failed', message: `mflux could not load the model: ${detail}` });
        else queue.push(job);
      }
    }
    next();
  });
  return state;
}

function stopWorker() {
  if (!worker) return;
  worker.stopping = true;
  worker.child.kill('SIGTERM');
  dying = worker;
  worker = null;
}

function next() {
  clearTimeout(idleTimer);
  if (worker?.running) return;
  const job = queue[0];
  if (!job) {
    if (worker && idleMinutes > 0) idleTimer = setTimeout(stopWorker, idleMinutes * 60_000);
    return;
  }
  if (worker && (worker.model !== job.model || worker.vaeTiling !== job.vaeTiling)) stopWorker();
  if (dying) return;
  if (!worker) {
    const model = listModels().find(item => item.id === job.model);
    if (!model) {
      queue.shift();
      Object.assign(job, { state: 'failed', message: `Cannot find the mflux model "${job.model}".` });
      return next();
    }
    for (const item of queue) if (item.model === job.model) item.loading = true;
    worker = startWorker(model, job.vaeTiling);
    return;
  }
  if (!worker.ready) return;
  queue.shift();
  job.output = outputPath(job.prefix);
  job.state = 'starting';
  worker.running = job;
  worker.child.stdin.write(JSON.stringify({
    id: job.id, prompt: job.prompt, negative: job.negative, width: job.width, height: job.height,
    steps: job.steps, guidance: job.guidance, seed: job.seed, stepCache: job.stepCache, output: job.output,
  }) + '\n');
}

export function enqueue(input) {
  const id = `mflux-${randomUUID()}`;
  const job = { id, ...input, state: 'queued', createdAt: Date.now() };
  jobs.set(id, job);
  queue.push(job);
  trimJobs();
  next();
  return id;
}

export function status(id) {
  const job = jobs.get(id);
  if (!job) return { state: 'failed', message: 'Cannot find this mflux job. MagicImage may have restarted.' };
  if (job.state === 'done') {
    const relative = job.output.slice(outputDir.length + 1);
    const filename = basename(relative);
    const subfolder = dirname(relative);
    return {
      state: 'done',
      images: [{ filename, url: '/api/image?' + new URLSearchParams({ filename, subfolder, type: 'mflux' }) }],
    };
  }
  if (job.state === 'failed' || job.state === 'cancelled') {
    return { state: 'failed', message: job.state === 'cancelled' ? 'Cancelled.' : job.message };
  }
  const position = queue.indexOf(job);
  return {
    state: 'pending',
    detail: job.state === 'running' || job.state === 'starting'
      ? (job.progress ? `mflux generating ${job.progress.step}/${job.progress.total}` : 'mflux preparing')
      : job.loading ? 'Loading the mflux model (about a minute the first time)' : `mflux queued (${position} ahead)`,
  };
}

export function cancel(ids) {
  let removed = 0;
  let interrupted = false;
  for (const id of ids) {
    const job = jobs.get(id);
    if (!job) continue;
    const index = queue.indexOf(job);
    if (index >= 0) {
      queue.splice(index, 1);
      job.state = 'cancelled';
      removed++;
    } else if (worker?.running === job) {
      job.state = 'cancelled';
      interrupted = true;
    }
  }
  // mflux cannot stop one image midway, so end the worker; the next job reloads the model
  if (interrupted) stopWorker();
  next();
  return { removed, interrupted };
}

export function imageFile(filename, subfolder) {
  const file = resolve(outputDir, subfolder || '.', filename);
  if (!file.startsWith(outputDir + sep) || !file.endsWith('.png')) return null;
  return existsSync(file) ? file : null;
}

export function shutdown() {
  stopWorker();
}
