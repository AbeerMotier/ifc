/**
 * ui.js — Pure DOM manipulation helpers.
 * No Three.js or web-ifc imports here; keeps UI concerns separate.
 */

// ── Loading overlay ─────────────────────────────────────────────────────────
const overlay    = document.getElementById('loading-overlay');
const loadText   = document.getElementById('loading-text');
const loadSub    = document.getElementById('loading-sub');
const progressFill = document.getElementById('progress-fill');

export function showLoading(message = 'Processing…') {
  loadText.textContent = message;
  loadSub.textContent  = '';
  progressFill.style.width = '0%';
  overlay.removeAttribute('hidden');
}

export function hideLoading() {
  overlay.setAttribute('hidden', '');
}

/**
 * @param {number} fraction  0–1
 * @param {string} subText
 */
export function updateProgress(fraction, subText = '') {
  progressFill.style.width = `${Math.round(fraction * 100)}%`;
  loadSub.textContent = subText;
}

// ── Error toast ─────────────────────────────────────────────────────────────
const errorToast   = document.getElementById('error-toast');
const errorMessage = document.getElementById('error-message');
const errorClose   = document.getElementById('error-close');
let _errorTimer;

errorClose.addEventListener('click', hideError);

export function showError(msg) {
  clearTimeout(_errorTimer);
  errorMessage.textContent = msg;
  errorToast.removeAttribute('hidden');
  _errorTimer = setTimeout(hideError, 8000);
}

export function hideError() {
  errorToast.setAttribute('hidden', '');
}

// ── Metadata panel ──────────────────────────────────────────────────────────
const metadataSection = document.getElementById('metadata-section');
const metadataContent = document.getElementById('metadata-content');

/**
 * @param {object} meta
 * @param {string} meta.projectName
 * @param {string} meta.description
 * @param {number} meta.elementCount
 * @param {object[]} categories    [{ label, count }]
 */
export function renderMetadata(meta, categories) {
  metadataContent.innerHTML = '';

  addMetaRow('Project', meta.projectName);
  if (meta.description) addMetaRow('Description', meta.description);

  addMetaRow(
    'Elements',
    `${meta.elementCount.toLocaleString()}`,
    true,   // highlight
  );

  for (const cat of categories) {
    addMetaRow(cat.label, cat.count.toLocaleString());
  }

  metadataSection.removeAttribute('hidden');
}

function addMetaRow(label, value, highlight = false) {
  const row = document.createElement('div');
  row.className = 'meta-row';
  row.innerHTML = `
    <span class="meta-label">${label}</span>
    <span class="meta-value${highlight ? ' highlight' : ''}">${escHtml(String(value))}</span>
  `;
  metadataContent.appendChild(row);
}

// ── Filter panel ────────────────────────────────────────────────────────────
const filterSection  = document.getElementById('filter-section');
const filterControls = document.getElementById('filter-controls');

/**
 * Render toggle rows for each element category.
 * @param {object[]} categories  [{ label, color, count, visible }]
 * @param {Function} onChange    (label: string, visible: boolean) => void
 */
export function renderFilters(categories, onChange) {
  filterControls.innerHTML = '';

  for (const cat of categories) {
    const row = document.createElement('div');
    row.className = 'filter-row';

    const toggle = document.createElement('div');
    toggle.className = 'filter-toggle active';
    toggle.dataset.label = cat.label;

    row.innerHTML = `
      <span class="filter-dot" style="background:${escHtml(cat.color)}"></span>
      <span class="filter-label">${escHtml(cat.label)}</span>
      <span class="filter-count">${cat.count.toLocaleString()}</span>
    `;
    row.insertBefore(toggle, row.firstChild);

    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const active = !toggle.classList.contains('active');
      toggle.classList.toggle('active', active);
      onChange(cat.label, active);
    });

    row.addEventListener('click', () => toggle.click());
    filterControls.appendChild(row);
  }

  filterSection.removeAttribute('hidden');
}

// ── Selection panel ─────────────────────────────────────────────────────────
const selectionSection = document.getElementById('selection-section');
const selectionInfo    = document.getElementById('selection-info');
const deselectBtn      = document.getElementById('deselect-btn');

export function renderSelectionInfo(info, onDeselect) {
  selectionInfo.innerHTML = '';

  addMetaRowTo(selectionInfo, 'Express ID', String(info.expressID));
  addMetaRowTo(selectionInfo, 'Type',       info.typeName);
  addMetaRowTo(selectionInfo, 'Name',       info.name);

  for (const [k, v] of Object.entries(info.properties)) {
    addMetaRowTo(selectionInfo, k, v);
  }

  selectionSection.removeAttribute('hidden');

  // Replace the listener each call to avoid duplicates
  const fresh = deselectBtn.cloneNode(true);
  deselectBtn.replaceWith(fresh);
  fresh.addEventListener('click', () => {
    clearSelection();
    onDeselect();
  });
}

export function clearSelection() {
  selectionSection.setAttribute('hidden', '');
  selectionInfo.innerHTML = '';
}

function addMetaRowTo(container, label, value) {
  const row = document.createElement('div');
  row.className = 'meta-row';
  row.innerHTML = `
    <span class="meta-label">${escHtml(label)}</span>
    <span class="meta-value">${escHtml(value)}</span>
  `;
  container.appendChild(row);
}

// ── File name display ───────────────────────────────────────────────────────
const fileNameEl = document.getElementById('file-name');

export function setFileName(name) {
  fileNameEl.textContent = name || 'No file selected';
}

// ── Stats overlay ───────────────────────────────────────────────────────────
const statsOverlay = document.getElementById('stats-overlay');
const statsFps     = document.getElementById('stats-fps');
const statsMeshes  = document.getElementById('stats-meshes');

export function showStats(meshCount) {
  statsOverlay.removeAttribute('hidden');
  statsMeshes.textContent = `${meshCount.toLocaleString()} meshes`;
}

export function updateFPS(fps) {
  statsFps.textContent = `${Math.round(fps)} fps`;
}

// ── Sanitisation helper ─────────────────────────────────────────────────────
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
