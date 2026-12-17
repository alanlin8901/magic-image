import { get, api, waitForResult, imageFigure } from './common.js';

const form = document.querySelector('form');
const generate = form.querySelector('.generate');
const portrait = get('portrait');
const original = get('original');
const prompt = get('prompt');
const message = get('message');
const reconnect = get('reconnect');
const connection = get('connection');
const job = get('job');
const results = get('results');
const cutout = get('cutout');
const cutoutResult = get('cutout-result');
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
let originalUrl;
let ready = false;
let active = false;
let pendingId;

function showError(text = '') {
  message.textContent = text;
  message.hidden = !text;
}

function updateControls() {
  generate.disabled = active || (!pendingId && (!ready || !originalUrl || !prompt.value.trim()));
  generate.textContent = active ? 'Waiting for ComfyUI' : pendingId ? 'Check result again' : 'Remove background and generate';
  portrait.disabled = prompt.disabled = active || Boolean(pendingId);
  reconnect.disabled = active;
}

async function connect() {
  ready = false;
  reconnect.hidden = true;
  connection.textContent = 'Checking the compose models';
  showError();
  updateControls();
  try {
    await api('/api/compose/config');
    connection.textContent = 'ComfyUI compose models ready';
    ready = true;
  } catch (error) {
    connection.textContent = 'Compose models not ready';
    reconnect.hidden = false;
    showError(error.message);
  } finally {
    updateControls();
  }
}

portrait.addEventListener('change', () => {
  if (originalUrl) URL.revokeObjectURL(originalUrl);
  originalUrl = undefined;
  original.removeAttribute('src');
  original.hidden = true;
  showError();
  const photo = portrait.files[0];
  if (photo?.size > 20 * 1024 * 1024) {
    portrait.value = '';
    showError('Choose a photo under 20 MB.');
  } else if (photo?.type && !photoTypes.has(photo.type)) {
    portrait.value = '';
    showError('Choose a JPG, PNG or WebP photo.');
  } else if (photo) {
    originalUrl = URL.createObjectURL(photo);
    original.src = originalUrl;
    original.hidden = false;
  }
  updateControls();
});

original.addEventListener('error', () => {
  if (!originalUrl) return;
  URL.revokeObjectURL(originalUrl);
  originalUrl = undefined;
  original.hidden = true;
  portrait.value = '';
  showError('Cannot read the photo. Choose a JPG, PNG or WebP file.');
  updateControls();
});

async function preparePhoto() {
  await original.decode();
  const { naturalWidth, naturalHeight } = original;
  const scale = Math.min(1, 1600 / Math.max(naturalWidth, naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(naturalWidth * scale);
  canvas.height = Math.round(naturalHeight * scale);
  if (Math.min(canvas.width, canvas.height) < 32) throw new Error('The photo is too small or too narrow. Choose another photo of a person.');
  const context = canvas.getContext('2d', { alpha: false });
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(original, 0, 0, canvas.width, canvas.height);
  const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!photo) throw new Error('Cannot convert the photo.');
  return photo;
}

function displayImages(images) {
  const photo = images.find(image => image.nodeId === 'photo');
  const person = images.find(image => image.nodeId === 'cutout');
  if (!photo || !person) throw new Error('ComfyUI did not return the complete result.');
  const previewError = () => showError('Cannot load the preview. Check that ComfyUI can still serve the output image.');
  results.replaceChildren(imageFigure(photo, 'Composed photo', previewError));
  cutoutResult.replaceChildren(imageFigure(person, 'Person on a transparent background', previewError));
  cutout.hidden = false;
}

prompt.addEventListener('input', updateControls);
reconnect.addEventListener('click', connect);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (generate.disabled) return;
  active = true;
  updateControls();
  showError();
  try {
    if (!pendingId) {
      job.textContent = 'Uploading the photo';
      const data = new FormData();
      data.set('prompt', prompt.value.trim());
      data.set('image', await preparePhoto(), 'portrait.png');
      const queued = await api('/api/compose', { method: 'POST', body: data });
      pendingId = queued.id;
    }
    job.textContent = 'Waiting for the cutout and result';
    const result = await waitForResult(pendingId);
    pendingId = undefined;
    if (result.state === 'failed') throw new Error(result.message);
    displayImages(result.images);
    job.textContent = 'Done';
  } catch (error) {
    job.textContent = pendingId ? 'Result check paused' : 'Compose failed';
    showError(error.message);
  } finally {
    active = false;
    updateControls();
  }
});

connect();
