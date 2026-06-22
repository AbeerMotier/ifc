/**
 * app.js — Application controller.
 * Wires together IFCScene (Three.js), IFCLoader (web-ifc WASM), and UI helpers.
 */

import { IFCScene }  from './scene.js';
import { IFCLoader } from './ifc-loader.js';
import * as UI        from './ui.js';

// ── Globals ─────────────────────────────────────────────────────────────────
const canvas    = document.getElementById('three-canvas');
const fileInput = document.getElementById('file-input');

const scene  = new IFCScene(canvas);
const loader = new IFCLoader();

// Loaded category data (needed for filter toggle callbacks)
let currentCategories = [];

// FPS averaging
let fpsBuf  = [];
let fpsLast = performance.now();

// ── FPS update ───────────────────────────────────────────────────────────────
scene.onFrame = (instantFPS) => {
  fpsBuf.push(instantFPS);
  const now = performance.now();
  if (now - fpsLast > 500) {
    const avg = fpsBuf.reduce((a, b) => a + b, 0) / (fpsBuf.length || 1);
    UI.updateFPS(avg);
    fpsBuf  = [];
    fpsLast = now;
  }
};

// ── Bootstrap ────────────────────────────────────────────────────────────────
(async () => {
  UI.showLoading('Initializing WebAssembly engine…');
  try {
    await loader.init();
    UI.hideLoading();
  } catch (err) {
    UI.hideLoading();
    UI.showError(`WASM init failed: ${err.message}. Ensure you have an internet connection.`);
    console.error('[IFC Viewer] WASM init error:', err);
  }
})();

// ── File input ───────────────────────────────────────────────────────────────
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
    UI.showError(`Could not read file: ${err.message}`);
    return;
  }

  await loadIFC(buffer);
  // Allow the same file to be re-opened
  fileInput.value = '';
});

// ── IFC loading pipeline ──────────────────────────────────────────────────────
async function loadIFC(buffer) {
  scene.clearMeshes();
  currentCategories = [];

  let result;
  try {
    result = await loader.load(buffer, onProgress);
  } catch (err) {
    UI.hideLoading();
    UI.showError(`Failed to parse IFC: ${err.message}`);
    console.error('[IFC Viewer] parse error:', err);
    return;
  }

  const { meshes, metadata, categories } = result;
  currentCategories = categories;

  if (meshes.length === 0) {
    UI.hideLoading();
    UI.showError('No renderable geometry found in this IFC file.');
    return;
  }

  for (const mesh of meshes) scene.addMesh(mesh);
  scene.fitCameraToModel();

  UI.renderMetadata(metadata, categories);
  UI.renderFilters(categories, onFilterToggle);
  UI.showStats(scene.meshCount);
  UI.hideLoading();
}

function onProgress(fraction, label) {
  UI.updateProgress(fraction, label);
}

// ── Filter toggle ─────────────────────────────────────────────────────────────
function onFilterToggle(label, visible) {
  const cat = currentCategories.find(c => c.label === label);
  if (!cat) return;
  scene.setVisibilityForIDs(cat.ids, visible);
}

// ── Click → element selection ─────────────────────────────────────────────────
let isDragging   = false;
let isPointerDown = false;
let downX = 0, downY = 0;

canvas.addEventListener('pointerdown', (e) => {
  isPointerDown = true;
  isDragging    = false;
  downX = e.clientX;
  downY = e.clientY;
});

canvas.addEventListener('pointermove', (e) => {
  if (!isPointerDown) return;
  const dx = e.clientX - downX;
  const dy = e.clientY - downY;
  if (dx * dx + dy * dy > 16) isDragging = true; // >4 px movement = drag
});

canvas.addEventListener('pointerup', () => { isPointerDown = false; });

canvas.addEventListener('click', (e) => {
  if (isDragging) return; // orbit/pan ended — not a selection click

  const expressID = scene.pick(e);
  if (expressID === null) {
    scene.selectByExpressID(null);
    UI.clearSelection();
    return;
  }

  scene.selectByExpressID(expressID);
  const info = loader.getElementInfo(expressID);
  UI.renderSelectionInfo(info, () => {
    scene.selectByExpressID(null);
  });
});
