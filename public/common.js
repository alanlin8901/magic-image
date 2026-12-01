export const get = id => document.getElementById(id);

export async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || '請求失敗。');
  return data;
}

export const postJson = (path, data) => api(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

export const translatePrompts = prompts => postJson('/api/translate', { prompts }).then(data => data.prompts);

export const combine = (...parts) => parts.map(part => part?.trim().replace(/^[,，]+|[,，]+$/g, '')).filter(Boolean).join(', ');

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function waitForResult(id, { signal, timeout = 30 * 60 * 1000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException('已停止', 'AbortError');
    const result = await api(`/api/jobs/${encodeURIComponent(id)}`);
    if (result.state !== 'pending') return result;
    await sleep(1500);
  }
  throw new Error('目前還沒收到結果，你可以繼續檢查。');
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
  download.textContent = '下載圖片';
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
