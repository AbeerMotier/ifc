/**
 * ifc-loader.js — Wraps the web-ifc WASM API.
 * Converts raw IFC geometry into Three.js meshes, builds element metadata,
 * and exposes helpers for type-based visibility and element selection info.
 *
 * Depends on: window.WebIFC (loaded via web-ifc-api-iife.js script tag)
 *             Three.js (imported below)
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.152.2/build/three.module.js';

// ── IFC element categories ──────────────────────────────────────────────────
// Each entry maps a WebIFC type constant name → display info.
const CATEGORIES = [
  { key: 'IFCWALL',             label: 'Walls',          color: '#4f9eff' },
  { key: 'IFCWALLSTANDARDCASE', label: 'Walls',          color: '#4f9eff' },
  { key: 'IFCSLAB',             label: 'Slabs',          color: '#a0a0c0' },
  { key: 'IFCCOLUMN',           label: 'Columns',        color: '#e8875a' },
  { key: 'IFCBEAM',             label: 'Beams',          color: '#c4885a' },
  { key: 'IFCDOOR',             label: 'Doors',          color: '#f5c842' },
  { key: 'IFCWINDOW',           label: 'Windows',        color: '#87ceeb' },
  { key: 'IFCSTAIR',            label: 'Stairs',         color: '#9b8dce' },
  { key: 'IFCROOF',             label: 'Roofs',          color: '#bd8f5e' },
  { key: 'IFCRAILING',          label: 'Railings',       color: '#7fc9a1' },
  { key: 'IFCPLATE',            label: 'Plates',         color: '#c0c0c0' },
  { key: 'IFCMEMBER',           label: 'Members',        color: '#a0805a' },
  { key: 'IFCFURNISHINGELEMENT',label: 'Furniture',      color: '#deb887' },
  { key: 'IFCFLOWSEGMENT',      label: 'Pipes / Ducts',  color: '#3dd68c' },
  { key: 'IFCSPACE',            label: 'Spaces',         color: '#ffffff' },
  { key: 'IFCOPENINGELEMENT',   label: 'Openings',       color: '#ffd700' },
];

// Interleaved vertex stride: [x, y, z, nx, ny, nz] per vertex
const VERTEX_STRIDE = 6;

// CDN prefix where web-ifc.wasm is hosted
const WASM_PATH = 'https://cdn.jsdelivr.net/npm/web-ifc@0.0.51/';

export class IFCLoader {
  constructor() {
    this._api       = null;
    this._modelID   = null;
    this._matCache  = new Map();   // colorKey  → THREE.Material
    this._typeMap   = new Map();   // typeName  → Set<expressID>
    this._idToType  = new Map();   // expressID → typeName
    this._idToName  = new Map();   // expressID → string (element Name)
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────

  async init() {
    if (this._api) return;                     // already initialised
    this._api = new WebIFC.IfcAPI();
    this._api.SetWasmPath(WASM_PATH);
    await this._api.Init();
  }

  /** Free current model without destroying the WASM engine. */
  closeModel() {
    if (this._modelID !== null) {
      try { this._api.CloseModel(this._modelID); } catch (_) {}
      this._modelID = null;
    }
    // Dispose cached materials (will be recreated for the next model)
    for (const mat of this._matCache.values()) mat.dispose();
    this._matCache.clear();
    this._typeMap.clear();
    this._idToType.clear();
    this._idToName.clear();
  }

  // ── Main entry point ───────────────────────────────────────────────────

  /**
   * Parse an ArrayBuffer containing an IFC file.
   * @param {ArrayBuffer}   buffer
   * @param {Function}      onProgress  (fraction: 0–1, label: string) => void
   * @returns {{ meshes: THREE.Mesh[], metadata: object, categories: object[] }}
   */
  async load(buffer, onProgress = () => {}) {
    this.closeModel();

    onProgress(0.02, 'Opening IFC model…');

    const data = new Uint8Array(buffer);
    this._modelID = this._api.OpenModel(data, {
      COORDINATE_TO_ORIGIN: true,   // auto-centre large coordinates
      USE_FAST_BOOLS:       false,  // more robust boolean operations
    });

    onProgress(0.08, 'Reading element types…');
    await this._buildTypeMaps();

    onProgress(0.15, 'Extracting geometry…');
    const meshes = this._streamGeometry(onProgress);

    onProgress(0.98, 'Collecting metadata…');
    const metadata   = this._readMetadata();
    const categories = this._buildCategories();

    onProgress(1.0, 'Done');
    return { meshes, metadata, categories };
  }

  // ── Type / Name maps ───────────────────────────────────────────────────

  _buildTypeMaps() {
    for (const cat of CATEGORIES) {
      const typeConst = WebIFC[cat.key];
      if (typeConst === undefined) continue;

      const ids = this._api.GetLineIDsWithType(this._modelID, typeConst);
      const set = new Set();
      for (let i = 0; i < ids.size(); i++) {
        const id = ids.get(i);
        set.add(id);
        // Map id to the canonical label (walls share a label)
        if (!this._idToType.has(id)) this._idToType.set(id, cat.label);
      }
      if (set.size === 0) continue;

      // Merge duplicate labels (e.g. IFCWALL + IFCWALLSTANDARDCASE → Walls)
      const existing = [...this._typeMap.entries()].find(([k]) => k === cat.label);
      if (existing) {
        for (const id of set) existing[1].add(id);
      } else {
        this._typeMap.set(cat.label, set);
      }
    }

    // Collect element names (best-effort — may not exist for all types)
    for (const [, ids] of this._typeMap) {
      for (const id of ids) {
        try {
          const line = this._api.GetLine(this._modelID, id, false);
          const name = line?.Name?.value;
          if (name) this._idToName.set(id, name);
        } catch (_) {}
      }
    }
  }

  // ── Geometry streaming ─────────────────────────────────────────────────

  /**
   * Walks every IFC mesh via StreamAllMeshes and builds Three.js Mesh objects.
   * One THREE.Mesh per placed geometry (for raycasting granularity).
   */
  _streamGeometry(onProgress) {
    const meshes = [];

    // Pre-count so we can report progress (StreamAllMeshes is synchronous)
    let total = 0;
    this._api.StreamAllMeshes(this._modelID, () => { total++; });

    let done = 0;
    const progressBase = 0.15;
    const progressRange = 0.80;

    this._api.StreamAllMeshes(this._modelID, (ifcMesh) => {
      const expressID = ifcMesh.expressID;
      const placed    = ifcMesh.geometries;

      for (let i = 0; i < placed.size(); i++) {
        const pg = placed.get(i);
        const threeMesh = this._placedToMesh(pg, expressID);
        if (threeMesh) meshes.push(threeMesh);
      }

      done++;
      if (total > 0 && done % 50 === 0) {
        const frac = progressBase + (done / total) * progressRange;
        onProgress(frac, `Processing elements… ${done} / ${total}`);
      }
    });

    return meshes;
  }

  /** Convert one placed geometry entry into a THREE.Mesh. */
  _placedToMesh(pg, expressID) {
    const { geometryExpressID, flatTransformation, color } = pg;

    // Fetch raw vertex/index data from WASM heap
    const wGeom = this._api.GetGeometry(this._modelID, geometryExpressID);
    const verts   = this._api.GetVertexArray(wGeom.GetVertexData(), wGeom.GetVertexDataSize());
    const indices = this._api.GetIndexArray(wGeom.GetIndexData(), wGeom.GetIndexDataSize());
    wGeom.delete(); // free WASM-side geometry immediately

    if (!verts || !indices || verts.length === 0 || indices.length === 0) return null;

    const geometry = this._buildGeometry(verts, indices, flatTransformation);
    const material = this._getOrCreateMaterial(color);

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.expressID = expressID;
    mesh.userData.typeName  = this._idToType.get(expressID) ?? 'Other';
    mesh.matrixAutoUpdate   = false; // geometry already world-transformed
    mesh.updateMatrix();

    return mesh;
  }

  /**
   * Build a BufferGeometry from web-ifc's interleaved float array.
   * web-ifc vertex layout: [x, y, z, nx, ny, nz, …]
   * The placement transform is baked in so raycasting works without matrix math.
   */
  _buildGeometry(verts, indices, flatTransformation) {
    const vertCount = verts.length / VERTEX_STRIDE;
    const positions = new Float32Array(vertCount * 3);
    const normals   = new Float32Array(vertCount * 3);

    for (let i = 0; i < vertCount; i++) {
      const base = i * VERTEX_STRIDE;
      positions[i * 3]     = verts[base];
      positions[i * 3 + 1] = verts[base + 1];
      positions[i * 3 + 2] = verts[base + 2];
      normals[i * 3]       = verts[base + 3];
      normals[i * 3 + 1]   = verts[base + 4];
      normals[i * 3 + 2]   = verts[base + 5];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal',   new THREE.BufferAttribute(normals,   3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));

    // Bake the placement transform into vertex positions
    const matrix = new THREE.Matrix4().fromArray(flatTransformation);
    geo.applyMatrix4(matrix);

    return geo;
  }

  // ── Material cache ─────────────────────────────────────────────────────

  _colorKey(c) {
    // Round to 2 decimal places to maximise cache hits while preserving visual fidelity
    return `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)},${c.w.toFixed(2)}`;
  }

  _getOrCreateMaterial(color) {
    const key = this._colorKey(color);
    if (this._matCache.has(key)) return this._matCache.get(key);

    const mat = new THREE.MeshLambertMaterial({
      color:       new THREE.Color(color.x, color.y, color.z),
      transparent: color.w < 0.98,
      opacity:     color.w,
      side:        THREE.DoubleSide,
    });
    this._matCache.set(key, mat);
    return mat;
  }

  // ── Metadata ───────────────────────────────────────────────────────────

  _readMetadata() {
    const meta = {
      projectName:  'Unknown',
      description:  '',
      schema:       '',
      elementCount: 0,
    };

    try {
      const ids = this._api.GetLineIDsWithType(this._modelID, WebIFC.IFCPROJECT);
      if (ids.size() > 0) {
        const proj       = this._api.GetLine(this._modelID, ids.get(0), false);
        meta.projectName = proj?.Name?.value        ?? 'Unknown';
        meta.description = proj?.Description?.value ?? '';
        meta.schema      = proj?.GlobalId?.value    ?? '';
      }
    } catch (_) {}

    // Total known-typed elements
    for (const [, set] of this._typeMap) meta.elementCount += set.size;
    return meta;
  }

  /** Build the categories array used by the UI filter panel. */
  _buildCategories() {
    const out = [];
    for (const [label, ids] of this._typeMap) {
      if (ids.size === 0) continue;
      const catDef = CATEGORIES.find(c => c.label === label);
      out.push({
        label,
        color: catDef?.color ?? '#888888',
        ids,          // Set<expressID> — shared reference (not copied)
        count: ids.size,
        visible: true,
      });
    }
    // Sort largest-first so the filter list is ordered by prevalence
    out.sort((a, b) => b.count - a.count);
    return out;
  }

  // ── Element info (for selection panel) ────────────────────────────────

  /**
   * @param {number} expressID
   * @returns {{ expressID, typeName, name, properties: object }}
   */
  getElementInfo(expressID) {
    const info = {
      expressID,
      typeName:   this._idToType.get(expressID) ?? 'Unknown',
      name:       this._idToName.get(expressID) ?? `Element #${expressID}`,
      properties: {},
    };

    // Best-effort property read — GetLine may fail for some entities
    try {
      const line = this._api.GetLine(this._modelID, expressID, false);
      if (line) {
        if (line.Tag?.value)         info.properties['Tag']         = line.Tag.value;
        if (line.Description?.value) info.properties['Description'] = line.Description.value;
        if (line.ObjectType?.value)  info.properties['Object Type'] = line.ObjectType.value;
        if (line.GlobalId?.value)    info.properties['GlobalId']    = line.GlobalId.value;
      }
    } catch (_) {}

    return info;
  }
}
