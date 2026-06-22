/**
 * ui.js — Pure DOM helpers.  No Three.js or web-ifc imports.
 *
 * All public functions are exported and called by app.js.
 * Sanitises user-derived strings before inserting into the DOM.
 */

// ── Loading overlay ───────────────────────────────────────────────────────────
const $overlay    = document.getElementById('loading-overlay');
const $loadText   = document.getElementById('loading-text');
const $loadSub    = document.getElementById('loading-sub');
const $progFill   = document.getElementById('progress-fill');

export function showLoading(msg = 'Processing…') {
  $loadText.textContent = msg;
  $loadSub.textContent  = '';
  $progFill.style.width = '0%';
  $overlay.removeAttribute('hidden');
}

export function hideLoading() {
  $overlay.setAttribute('hidden', '');
}

/** @param {number} f 0–1  @param {string} sub  sub-status line */
export function updateProgress(f, sub = '') {
  $progFill.style.width = `${Math.round(Math.min(f, 1) * 100)}%`;
  $loadSub.textContent  = sub;
}

// ── Error toast ───────────────────────────────────────────────────────────────
const $errToast = document.getElementById('error-toast');
const $errMsg   = document.getElementById('error-message');
let   _errTimer;

document.getElementById('error-close').addEventListener('click', hideError);

export function showError(msg) {
  clearTimeout(_errTimer);
  $errMsg.textContent = msg;
  $errToast.removeAttribute('hidden');
  _errTimer = setTimeout(hideError, 10_000);
}

export function hideError() { $errToast.setAttribute('hidden', ''); }

// ── File-name label ───────────────────────────────────────────────────────────
export function setFileName(name) {
  document.getElementById('file-name').textContent = name || 'No file selected';
}

// ── Stats overlay ─────────────────────────────────────────────────────────────
const $stats       = document.getElementById('stats-overlay');
const $statsFPS    = document.getElementById('stats-fps');
const $statsMeshes = document.getElementById('stats-meshes');

export function showStats(meshCount) {
  $stats.removeAttribute('hidden');
  $statsMeshes.textContent = `${meshCount.toLocaleString()} meshes`;
}

export function updateFPS(fps) {
  $statsFPS.textContent = `${Math.round(fps)} fps`;
}

// ── Metadata panel ────────────────────────────────────────────────────────────
const $metaSection  = document.getElementById('metadata-section');
const $metaContent  = document.getElementById('metadata-content');
const $storeyList   = document.getElementById('storey-list');
const $storeySection = document.getElementById('storey-section');

/**
 * @param {object}   meta         Metadata from worker
 * @param {object[]} categories   [{ label, count }]
 */
export function renderMetadata(meta, categories) {
  $metaContent.innerHTML = '';

  _row($metaContent, 'Project',    meta.projectName, true);
  if (meta.buildingName) _row($metaContent, 'Building', meta.buildingName);
  if (meta.siteName)     _row($metaContent, 'Site',     meta.siteName);
  if (meta.description)  _row($metaContent, 'Description', meta.description);
  _row($metaContent, 'Elements', meta.totalElements.toLocaleString(), false, 'highlight');

  for (const cat of categories) {
    _row($metaContent, cat.label, cat.count.toLocaleString());
  }

  $metaSection.removeAttribute('hidden');

  // Storeys
  if (meta.storeys?.length > 0) {
    $storeyList.innerHTML = meta.storeys
      .map((s, i) => `<div class="storey-item">
        <span class="storey-dot"></span>
        <span class="storey-name">${esc(s)}</span>
        <span class="storey-badge">${i + 1}</span>
      </div>`)
      .join('');
    $storeySection.removeAttribute('hidden');
  }
}

// ── Filter panel ──────────────────────────────────────────────────────────────
const $filterSection  = document.getElementById('filter-section');
const $filterControls = document.getElementById('filter-controls');

/**
 * @param {object[]} categories  [{ label, color, count, visible }]
 * @param {Function} onChange    (label: string, visible: boolean) => void
 */
export function renderFilters(categories, onChange) {
  $filterControls.innerHTML = '';

  // Show-all / Hide-all quick actions
  const bar = document.createElement('div');
  bar.className = 'filter-quick';
  bar.innerHTML = `<button class="link-btn" id="filters-all">All</button>
                   <span class="sep">·</span>
                   <button class="link-btn" id="filters-none">None</button>`;
  $filterControls.appendChild(bar);

  document.getElementById('filters-all').onclick  = () => _setAllFilters(true,  onChange);
  document.getElementById('filters-none').onclick = () => _setAllFilters(false, onChange);

  for (const cat of categories) {
    const row = document.createElement('div');
    row.className = 'filter-row';

    const toggle = document.createElement('div');
    toggle.className = 'filter-toggle active';
    toggle.dataset.label = cat.label;

    row.innerHTML = `
      <span class="filter-dot" style="background:${esc(cat.color)}"></span>
      <span class="filter-label">${esc(cat.label)}</span>
      <span class="filter-count">${cat.count.toLocaleString()}</span>
    `;
    row.insertBefore(toggle, row.firstChild);

    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const now = toggle.classList.toggle('active');
      onChange(cat.label, now);
    });
    row.addEventListener('click', () => toggle.click());
    $filterControls.appendChild(row);
  }

  $filterSection.removeAttribute('hidden');
}

function _setAllFilters(visible, onChange) {
  document.querySelectorAll('.filter-toggle').forEach(t => {
    t.classList.toggle('active', visible);
    onChange(t.dataset.label, visible);
  });
}

// ── Selection panel ───────────────────────────────────────────────────────────
const $selSection = document.getElementById('selection-section');
const $selContent = document.getElementById('selection-content');

/**
 * @param {object}   info        Element info from worker
 * @param {Function} onDeselect  Called when user clears selection
 */
export function renderSelectionInfo(info, onDeselect) {
  $selContent.innerHTML = '';

  // Basic attributes
  const attrs = document.createElement('div');
  attrs.className = 'meta-grid';
  _row(attrs, 'Type',    info.label);
  if (info.name)       _row(attrs, 'Name',        info.name);
  if (info.tag)        _row(attrs, 'Tag',         info.tag);
  if (info.objectType) _row(attrs, 'Object Type', info.objectType);
  if (info.description) _row(attrs, 'Description', info.description);
  _row(attrs, 'Express ID', String(info.expressID));
  if (info.globalId)   _row(attrs, 'GlobalId',    info.globalId);
  $selContent.appendChild(attrs);

  // Property sets as <details> accordions
  if (info.propertySets?.length > 0) {
    const psetWrap = document.createElement('div');
    psetWrap.className = 'pset-list';

    for (const pset of info.propertySets) {
      const entries = Object.entries(pset.entries ?? {});
      if (entries.length === 0) continue;

      const det = document.createElement('details');
      det.className = 'pset';
      det.innerHTML = `<summary class="pset-header">
        ${esc(pset.name)}
        <span class="pset-count">${entries.length}</span>
      </summary>`;

      const body = document.createElement('div');
      body.className = 'pset-body';
      for (const [k, v] of entries) {
        const r = document.createElement('div');
        r.className = 'pset-row';
        r.innerHTML = `<span class="pset-key">${esc(k)}</span><span class="pset-val">${esc(v)}</span>`;
        body.appendChild(r);
      }
      det.appendChild(body);
      psetWrap.appendChild(det);
    }

    if (psetWrap.children.length > 0) $selContent.appendChild(psetWrap);
  }

  $selSection.removeAttribute('hidden');

  // Replace onclick each call — avoids stale listener accumulation
  document.getElementById('deselect-btn').onclick = () => {
    clearSelection();
    onDeselect();
  };
}

export function clearSelection() {
  $selSection.setAttribute('hidden', '');
  $selContent.innerHTML = '';
}

// ── Toolbar button states ─────────────────────────────────────────────────────
export function setToolbarActive(id, active) {
  const btn = document.getElementById(id);
  if (btn) btn.classList.toggle('active', active);
}

// ── Explode slider value display ──────────────────────────────────────────────
export function updateExplodeLabel(val) {
  const el = document.getElementById('explode-val');
  if (el) el.textContent = Math.round(val * 100) + '%';
}

// ── Collapsible sidebar sections ──────────────────────────────────────────────
export function initCollapsibles() {
  document.querySelectorAll('.collapsible-header').forEach((header) => {
    header.addEventListener('click', () => {
      const section = header.closest('.panel-section');
      if (!section) return;
      section.classList.toggle('collapsed');
    });
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function _row(container, label, value, emphasize = false, extraClass = '') {
  const d = document.createElement('div');
  d.className = 'meta-row';
  d.innerHTML = `
    <span class="meta-label">${esc(label)}</span>
    <span class="meta-value${extraClass ? ' ' + extraClass : ''}${emphasize ? ' bold' : ''}">${esc(String(value))}</span>
  `;
  container.appendChild(d);
}

/** Escape HTML special characters to prevent XSS */
function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
