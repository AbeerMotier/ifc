/**
 * ifc-loader.js — Bridge between the Web Worker (WASM) and the Three.js scene.
 *
 * Responsibilities:
 *   • Spawn and communicate with js/worker.js
 *   • Receive geometry batches → build THREE.Mesh objects
 *   • Cache materials (shared across all meshes of the same colour)
 *   • Provide on-demand element property lookup (via worker GET_PROPS)
 *   • Track category → Set<expressID> for filter visibility
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.152.2/build/three.module.js';

// UI-facing colour assigned to each category label in the filter panel.
// These are display colours only; actual mesh shading uses IFC-embedded colour.
export const CATEGORY_COLORS = {
  'Walls':         '#4f9eff',
  'Slabs':         '#a0a0c8',
  'Columns':       '#e8875a',
  'Beams':         '#c4885a',
  'Footings':      '#8a7055',
  'Doors':         '#f5c842',
  'Windows':       '#87ceeb',
  'Stairs':        '#9b8dce',
  'Roofs':         '#bd8f5e',
  'Railings':      '#7fc9a1',
  'Plates':        '#c8c8c8',
  'Members':       '#a0805a',
  'Coverings':     '#d4b89c',
  'Curtain Walls': '#6bb8e8',
  'Spaces':        '#c0e8ff',
  'MEP':           '#3dd68c',
  'Furniture':     '#deb887',
  'Electrical':    '#ffdd44',
  'Openings':      '#ffd700',
  'Generic':       '#909090',
  'Other':         '#666666',
};

// IfcSpace gets overridden to a transparent shade regardless of IFC colours.
const SPACE_COLOR = { r: 0.6, g: 0.88, b: 1.0, a: 0.1 };

export class IFCLoader {
  constructor() {
    this._worker      = null;
    this._matCache    = new Map();   // colourKey → THREE.Material
    this._labelToIDs  = new Map();   // label     → Set<expressID>

    // Pending promise for on-demand property requests
    this._propResolve = null;
  }

  // ── Worker lifecycle ─────────────────────────────────────────────────────────

  /**
   * Spawn the worker and wait for WASM to initialise.
   * @returns {Promise<void>}
   */
  init() {
    return new Promise((resolve, reject) => {
      this._worker = new Worker('./js/worker.js');
      this._worker.onerror = (e) => reject(new Error(`Worker error: ${e.message}`));
      this._worker.onmessage = ({ data }) => {
        if (data.type === 'READY') {
          this._worker.onmessage = null; // hand off to full handler below
          resolve();
        } else if (data.type === 'ERROR') {
          reject(new Error(data.payload.message));
        }
      };
      this._worker.postMessage({ cmd: 'INIT' });
    });
  }

  /** Dispose materials and the worker (call on page unload or reset). */
  dispose() {
    if (this._worker) { this._worker.terminate(); this._worker = null; }
    for (const m of this._matCache.values()) m.dispose();
    this._matCache.clear();
    this._labelToIDs.clear();
  }

  // ── Main load pipeline ───────────────────────────────────────────────────────

  /**
   * Parse an IFC ArrayBuffer using the background worker, building Three.js meshes
   * as geometry batches arrive (progressive rendering).
   *
   * @param {ArrayBuffer}  buffer
   * @param {Function}     onMesh      (mesh: THREE.Mesh) => void
   * @param {Function}     onProgress  (f: 0-1, label: string) => void
   * @returns {Promise<{ metadata, categories }>}
   */
  load(buffer, { onMesh, onProgress }) {
    return new Promise((resolve, reject) => {
      // Dispose previous run's materials
      for (const m of this._matCache.values()) m.dispose();
      this._matCache.clear();
      this._labelToIDs.clear();

      let resolvedMeta = null;

      this._worker.onmessage = ({ data }) => {
        const { type, payload } = data;

        switch (type) {
          case 'PROGRESS':
            onProgress?.(payload.f, payload.label);
            break;

          case 'GEOMETRY_BATCH':
            for (const entry of payload.meshes) {
              const mesh = this._entryToMesh(entry);
              if (mesh) onMesh?.(mesh);
            }
            onProgress?.(payload.f, `Processing… ${payload.done} / ${payload.total}`);
            break;

          case 'METADATA':
            resolvedMeta = payload.meta;
            break;

          case 'COMPLETE':
            onProgress?.(1.0, 'Done');
            resolve({
              metadata:   resolvedMeta,
              categories: this._buildCategories(),
            });
            break;

          case 'ERROR':
            reject(new Error(payload.message));
            break;
        }
      };

      // Transfer buffer ownership to the worker (zero-copy)
      this._worker.postMessage({ cmd: 'LOAD', payload: { buffer } }, [buffer]);
    });
  }

  // ── Geometry conversion (main thread) ────────────────────────────────────────

  _entryToMesh(entry) {
    const { eID, label, positions, normals, indices, matrix, color } = entry;

    // Register in category map
    if (!this._labelToIDs.has(label)) this._labelToIDs.set(label, new Set());
    this._labelToIDs.get(label).add(eID);

    // Build geometry — transforms are baked by the worker but the matrix must
    // still be applied in the main thread for correct world-space raycasting
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal',   new THREE.BufferAttribute(normals,   3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.applyMatrix4(new THREE.Matrix4().fromArray(matrix));

    const mat  = this._getMaterial(color, label);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.expressID = eID;
    mesh.userData.label     = label;
    mesh.matrixAutoUpdate   = false;
    mesh.updateMatrix();

    return mesh;
  }

  // ── Material cache ────────────────────────────────────────────────────────────

  _getMaterial(color, label) {
    // IfcSpace → forced transparent blue regardless of IFC-defined colour
    const c = label === 'Spaces' ? SPACE_COLOR : color;

    const key = `${c.r.toFixed(2)},${c.g.toFixed(2)},${c.b.toFixed(2)},${c.a.toFixed(2)}`;
    if (this._matCache.has(key)) return this._matCache.get(key);

    const mat = new THREE.MeshLambertMaterial({
      color:       new THREE.Color(c.r, c.g, c.b),
      transparent: c.a < 0.98,
      opacity:     Math.max(c.a, label === 'Spaces' ? 0.08 : 0.05),
      side:        label === 'Spaces' ? THREE.BackSide : THREE.DoubleSide,
      depthWrite:  c.a >= 0.95,
    });
    this._matCache.set(key, mat);
    return mat;
  }

  // ── Category data (for filter panel) ─────────────────────────────────────────

  _buildCategories() {
    const cats = [];
    for (const [label, ids] of this._labelToIDs) {
      if (ids.size === 0) continue;
      cats.push({
        label,
        color:   CATEGORY_COLORS[label] ?? CATEGORY_COLORS['Other'],
        ids,           // Set<expressID> — live reference
        count:   ids.size,
        visible: true,
      });
    }
    return cats.sort((a, b) => b.count - a.count);
  }

  // ── Element properties (on-demand) ────────────────────────────────────────────

  /**
   * Request IFC properties for the selected element from the worker.
   * @param {number} expressID
   * @returns {Promise<object>}
   */
  getElementInfo(expressID) {
    return new Promise((resolve) => {
      // Stash the previous message handler and restore it after receiving ELEMENT_PROPS
      const prev = this._worker.onmessage;
      this._worker.onmessage = ({ data }) => {
        if (data.type === 'ELEMENT_PROPS') {
          this._worker.onmessage = prev;
          resolve(data.payload.info);
        } else {
          // Re-route other messages to the previous handler while waiting
          prev?.({ data });
        }
      };
      this._worker.postMessage({ cmd: 'GET_PROPS', payload: { expressID } });
    });
  }
}
