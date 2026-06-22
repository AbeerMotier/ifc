/**
 * app.js — Application controller.
 * Coordinates IFCScene, IFCLoader, and UI helpers.
 * All heavy work (WASM parsing) runs in the background Web Worker.
 */
import { IFCScene }  from './scene.js';
import { IFCLoader } from './ifc-loader.js';
import * as UI        from './ui.js';

// ── DOM references ────────────────────────────────────────────────────────────
const canvas    = document.getElementById('three-canvas');
const fileInput = document.getElementById('file-input');

// ── Core objects ──────────────────────────────────────────────────────────────
const scene  = new IFCScene(canvas);
const loader = new IFCLoader();

/** Currently loaded categories — needed by the filter callback. */
let categories = [];

// ── FPS sampling ──────────────────────────────────────────────────────────────
const fpsBuf = [];
let   fpsTs  = performance.now();
scene.onFrame = (fps) => {
  fpsBuf.push(fps);
  const now = performance.now();
  if (now - fpsTs > 600) {
    UI.updateFPS(fpsBuf.reduce((a, b) => a + b, 0) / fpsBuf.length);
    fpsBuf.length = 0;
    fpsTs = now;
  }
};

// ── Bootstrap: initialise WASM in worker ─────────────────────────────────────
(async () => {
  UI.showLoading('Initializing WebAssembly engine…');
  UI.initCollapsibles();
  try {
    await loader.init();
    UI.hideLoading();
  } catch (err) {
    UI.hideLoading();
    UI.showError(`WASM init failed: ${err.message}`);
    console.error('[app] WASM init:', err);
  }
})();

// ── File upload ───────────────────────────────────────────────────────────────
fileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.ifc')) {
    UI.showError('Please select a valid .ifc file.');
    return;
  }

  UI.setFileName(file.name);
  UI.clearSelection();
  UI.showLoading('Reading file…');

  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    UI.hideLoading();
    UI.showError(`Cannot read file: ${err.message}`);
    return;
  }

  await loadIFC(buffer);
  fileInput.value = '';   // allow re-uploading same file
});

// ── Core IFC load pipeline ────────────────────────────────────────────────────
async function loadIFC(buffer) {
  scene.clearMeshes();
  categories = [];

  let result;
  try {
    result = await loader.load(buffer, {
      onMesh:     (mesh) => scene.addMesh(mesh),
      onProgress: (f, label) => UI.updateProgress(f, label),
    });
  } catch (err) {
    UI.hideLoading();
    UI.showError(`Failed to parse IFC: ${err.message}`);
    console.error('[app] IFC parse:', err);
    return;
  }

  if (scene.meshCount === 0) {
    UI.hideLoading();
    UI.showError('No renderable geometry found in this IFC file.');
    return;
  }

  categories = result.categories;

  scene.fitCamera();
  UI.renderMetadata(result.metadata, categories);
  UI.renderFilters(categories, onFilterToggle);
  UI.showStats(scene.meshCount);
  UI.hideLoading();
}

// ── Toolbar actions ───────────────────────────────────────────────────────────
document.getElementById('btn-fit').addEventListener('click', () => scene.fitCamera());

['btn-front', 'btn-top', 'btn-right', 'btn-iso'].forEach((id) => {
  const preset = id.replace('btn-', '');
  document.getElementById(id).addEventListener('click', () => scene.setView(preset));
});

document.getElementById('btn-wireframe').addEventListener('click', (e) => {
  const active = scene.toggleWireframe();
  e.currentTarget.classList.toggle('active', active);
});

document.getElementById('btn-screenshot').addEventListener('click', () => {
  const url  = scene.screenshot();
  const link = document.createElement('a');
  link.href     = url;
  link.download = 'ifc-viewer.png';
  link.click();
});

// Explode slider
const explodeSlider = document.getElementById('explode-slider');
explodeSlider.addEventListener('input', () => {
  const val = parseFloat(explodeSlider.value);
  scene.setExplode(val);
  UI.updateExplodeLabel(val);
});

// ── Element type filters ──────────────────────────────────────────────────────
function onFilterToggle(label, visible) {
  const cat = categories.find(c => c.label === label);
  if (cat) scene.setVisibilityForIDs(cat.ids, visible);
}

// ── Element selection via raycasting ─────────────────────────────────────────
let pointerDown = false;
let dragging    = false;
let downX = 0, downY = 0;

canvas.addEventListener('pointerdown', (e) => {
  pointerDown = true; dragging = false;
  downX = e.clientX; downY = e.clientY;
});
canvas.addEventListener('pointermove', (e) => {
  if (!pointerDown) return;
  if ((e.clientX - downX) ** 2 + (e.clientY - downY) ** 2 > 16) dragging = true;
});
canvas.addEventListener('pointerup', () => { pointerDown = false; });

canvas.addEventListener('click', async (e) => {
  if (dragging) return;

  const expressID = scene.pick(e);
  if (expressID === null) {
    scene.selectByExpressID(null);
    UI.clearSelection();
    return;
  }

  // Highlight first (instant), then populate the property panel asynchronously.
  // Property lookup from the worker is sub-millisecond after indexing.
  scene.selectByExpressID(expressID);
  UI.clearSelection();

  try {
    const info = await loader.getElementInfo(expressID);
    UI.renderSelectionInfo(info, () => scene.selectByExpressID(null));
  } catch (err) {
    console.warn('[app] getElementInfo:', err);
  }
});
