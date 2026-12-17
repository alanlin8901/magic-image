// Reads JSON prompts from a folder.
// A regular .json is one character or scene: { name, positive, negative, variants, count, seed, overrides, enabled }
// _shared.json is shared by its folder and subfolders: { label, positive, negative, overrides, types }
import { isObject } from './common.js';

export const sharedFile = /^_(shared|common)\.json$/i;
const maxFileSize = 256 * 1024;
const text = value => typeof value === 'string' ? value.trim() : '';
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max ? value : undefined;

function normalizeShared(raw) {
  if (!isObject(raw)) return null;
  const types = isObject(raw.types)
    ? Object.fromEntries(Object.entries(raw.types).filter(([, value]) => isObject(value)).map(([key, value]) => [key, normalizeShared(value)]))
    : {};
  return {
    label: text(raw.label), positive: text(raw.positive ?? raw.prompt), negative: text(raw.negative),
    overrides: isObject(raw.overrides) ? raw.overrides : {}, types,
  };
}

function normalizeVariant(raw, index) {
  if (typeof raw === 'string') return { name: `Variant ${index + 1}`, positive: raw.trim(), negative: '', overrides: {} };
  if (!isObject(raw)) return null;
  return {
    name: text(raw.name) || `Variant ${index + 1}`, positive: text(raw.positive ?? raw.prompt), negative: text(raw.negative),
    overrides: isObject(raw.overrides) ? raw.overrides : {},
    count: integer(raw.count, 1, 20), seed: integer(raw.seed, 0, Number.MAX_SAFE_INTEGER),
  };
}

function normalizeEntry(raw, path, dir, index, total) {
  const where = total > 1 ? `${path} item ${index + 1}` : path;
  if (!isObject(raw)) return `${where}: must be an object.`;
  const positive = text(raw.positive ?? raw.prompt);
  const variants = Array.isArray(raw.variants) ? raw.variants.map(normalizeVariant).filter(Boolean) : [];
  if (!positive && !variants.some(variant => variant.positive)) return `${where}: missing positive.`;
  const fileName = path.split('/').pop().replace(/\.json$/i, '');
  return {
    id: `${path}#${index}`, path, dir,
    name: text(raw.name) || (total > 1 ? `${fileName}-${index + 1}` : fileName),
    type: text(raw.type), positive, negative: text(raw.negative),
    variants: variants.length ? variants : [{ name: '', positive: '', negative: '', overrides: {} }],
    count: integer(raw.count, 1, 20) ?? 1,
    seed: integer(raw.seed, 0, Number.MAX_SAFE_INTEGER),
    overrides: isObject(raw.overrides) ? raw.overrides : {},
    enabled: raw.enabled !== false,
  };
}

export async function readSource(fileList) {
  const files = [...fileList].filter(file => /\.json$/i.test(file.name) && !file.name.startsWith('.'));
  const shared = {};
  const entries = [];
  const errors = [];
  const paths = files.map(file => file.webkitRelativePath || file.name);
  const firstDirs = new Set(paths.map(path => path.includes('/') ? path.split('/')[0] : ''));
  const root = firstDirs.size === 1 ? [...firstDirs][0] : '';
  files.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, 'zh-Hant', { numeric: true }));
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    const dir = path.split('/').slice(0, -1).join('/');
    if (file.size > maxFileSize) { errors.push(`${path}: file is larger than 256 KB.`); continue; }
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch (error) {
      errors.push(`${path}: invalid JSON (${error.message})`);
      continue;
    }
    if (sharedFile.test(file.name)) {
      const value = normalizeShared(data);
      if (value) shared[dir] = value; else errors.push(`${path}: shared settings must be an object.`);
      continue;
    }
    const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [data];
    list.forEach((item, index) => {
      const entry = normalizeEntry(item, path, dir, index, list.length);
      if (typeof entry === 'string') errors.push(entry); else entries.push(entry);
    });
  }
  return { root, shared, entries, errors, fileCount: files.length };
}

export function sharedChain(source, entry) {
  const parts = entry.dir ? entry.dir.split('/') : [];
  const dirs = ['', ...parts.map((_, index) => parts.slice(0, index + 1).join('/'))];
  const chain = [];
  for (const dir of [...new Set(dirs)]) {
    const item = source.shared[dir];
    if (!item) continue;
    chain.push(item);
    if (entry.type && item.types?.[entry.type]) chain.push(item.types[entry.type]);
  }
  return chain;
}

export function groupOf(source, entry) {
  const relative = source.root && entry.dir.startsWith(source.root) ? entry.dir.slice(source.root.length).replace(/^\//, '') : entry.dir;
  const key = relative || entry.type || 'Uncategorized';
  const chain = sharedChain(source, entry);
  const own = source.shared[entry.dir];
  const label = (relative ? own?.label : '') || (entry.type && chain.at(-1)?.label) || key;
  return { key, label };
}

export function groups(source) {
  const map = new Map();
  for (const entry of source.entries) {
    const { key, label } = groupOf(source, entry);
    if (!map.has(key)) map.set(key, { key, label, entries: [], chain: sharedChain(source, entry) });
    map.get(key).entries.push(entry);
  }
  return [...map.values()];
}

// Expand into individual generation jobs (global prefix and model parameters are not merged yet)
export function expand(source) {
  const jobs = [];
  for (const entry of source.entries) {
    if (!entry.enabled) continue;
    const chain = sharedChain(source, entry);
    const group = groupOf(source, entry);
    for (const variant of entry.variants) {
      const count = variant.count ?? entry.count;
      const seed = variant.seed ?? entry.seed;
      for (let index = 0; index < count; index++) {
        jobs.push({
          entry, group, variant: variant.name, index, count,
          positiveParts: [...chain.map(item => item.positive), entry.positive, variant.positive],
          negativeParts: [...chain.map(item => item.negative), entry.negative, variant.negative],
          overrides: [...chain.map(item => item.overrides), entry.overrides, variant.overrides],
          seed: seed === undefined ? undefined : seed + index,
        });
      }
    }
  }
  return jobs;
}
