/**
 * worker.js — Web Worker: runs web-ifc WASM on a background thread
 * so the main thread (and UI) stays responsive during IFC parsing.
 *
 * Protocol  (main → worker):
 *   { cmd: 'INIT' }
 *   { cmd: 'LOAD',      payload: { buffer } }   ← buffer is Transferable
 *   { cmd: 'GET_PROPS', payload: { expressID } }
 *
 * Protocol  (worker → main):
 *   { type: 'READY' }
 *   { type: 'PROGRESS',       payload: { f: 0-1, label } }
 *   { type: 'GEOMETRY_BATCH', payload: { meshes, done, total, f } }  ← typed arrays transferred
 *   { type: 'METADATA',       payload: { meta } }
 *   { type: 'COMPLETE' }
 *   { type: 'ELEMENT_PROPS',  payload: { info } }
 *   { type: 'ERROR',          payload: { message } }
 */

/* global WebIFC */
// Local web-ifc (no CDN). Paths are resolved relative to THIS worker's URL
// (js/worker.js), so "../libs/..." points at the project-root /libs/ folder.
// Files are vendored from web-ifc@0.0.57 — the IIFE build + matching .wasm.
importScripts('../libs/web-ifc/web-ifc-api-iife.js');

// ─── Config ───────────────────────────────────────────────────────────────────
// Directory that contains web-ifc.wasm (and web-ifc-mt.wasm). Also relative to
// the worker URL. web-ifc's locateFile() prepends this to the wasm filename.
const WASM_PATH = '../libs/web-ifc/';
const BATCH_SZ  = 100;  // placed geometries per batch message
const STRIDE    = 6;    // web-ifc vertex layout: [x,y,z, nx,ny,nz]

// ─── IFC element type catalogue ───────────────────────────────────────────────
// Entries sharing a label are merged in the count and filter panel.
// Covers IFC2x3 and IFC4 — web-ifc normalises both schemas.
const TYPES = [
  // Structural elements
  { key: 'IFCWALL',                       label: 'Walls'      },
  { key: 'IFCWALLSTANDARDCASE',           label: 'Walls'      },
  { key: 'IFCSLAB',                       label: 'Slabs'      },
  { key: 'IFCCOLUMN',                     label: 'Columns'    },
  { key: 'IFCBEAM',                       label: 'Beams'      },
  { key: 'IFCFOOTING',                    label: 'Footings'   },
  { key: 'IFCPILE',                       label: 'Footings'   },
  // Architecture
  { key: 'IFCDOOR',                       label: 'Doors'      },
  { key: 'IFCWINDOW',                     label: 'Windows'    },
  { key: 'IFCSTAIR',                      label: 'Stairs'     },
  { key: 'IFCSTAIRFLIGHT',                label: 'Stairs'     },
  { key: 'IFCROOF',                       label: 'Roofs'      },
  { key: 'IFCRAILING',                    label: 'Railings'   },
  { key: 'IFCPLATE',                      label: 'Plates'     },
  { key: 'IFCMEMBER',                     label: 'Members'    },
  { key: 'IFCCOVERING',                   label: 'Coverings'  },
  { key: 'IFCCURTAINWALL',                label: 'Curtain Walls' },
  // Spatial
  { key: 'IFCSPACE',                      label: 'Spaces'     },
  { key: 'IFCZONE',                       label: 'Spaces'     },
  // MEP
  { key: 'IFCFLOWSEGMENT',               label: 'MEP'        },
  { key: 'IFCFLOWTERMINAL',              label: 'MEP'        },
  { key: 'IFCFLOWFITTING',              label: 'MEP'        },
  { key: 'IFCFLOWCONTROLLER',            label: 'MEP'        },
  { key: 'IFCDISTRIBUTIONCONTROLELEMENT',label: 'MEP'        },
  { key: 'IFCDISTRIBUTIONFLOWELEMENT',   label: 'MEP'        },
  // Furniture & equipment
  { key: 'IFCFURNISHINGELEMENT',         label: 'Furniture'  },
  { key: 'IFCELECTRICALELEMENT',         label: 'Electrical' },
  // Misc
  { key: 'IFCOPENINGELEMENT',            label: 'Openings'   },
  { key: 'IFCBUILDINGELEMENTPROXY',      label: 'Generic'    },
  { key: 'IFCPROXY',                     label: 'Generic'    },
];

// ─── State ────────────────────────────────────────────────────────────────────
let api         = null;
let modelID     = null;
let idToLabel   = new Map();   // expressID → category label
let idToPsets   = new Map();   // expressID → psetID[] (property index)

// ─── Message routing ──────────────────────────────────────────────────────────
self.onmessage = async ({ data }) => {
  const { cmd, payload } = data;
  try {
    if      (cmd === 'INIT')      await handleInit();
    else if (cmd === 'LOAD')      await handleLoad(payload.buffer);
    else if (cmd === 'GET_PROPS') handleGetProps(payload.expressID);
  } catch (err) {
    emit('ERROR', { message: err?.message ?? String(err) });
  }
};

// ─── INIT ─────────────────────────────────────────────────────────────────────
async function handleInit() {
  api = new WebIFC.IfcAPI();
  api.SetWasmPath(WASM_PATH);
  await api.Init();
  emit('READY', {});
}

// ─── LOAD ─────────────────────────────────────────────────────────────────────
async function handleLoad(buffer) {
  if (!api) throw new Error('Call INIT before LOAD');
  resetState();

  emit('PROGRESS', { f: 0.02, label: 'Opening IFC model…' });

  let data;
  try {
    data = new Uint8Array(buffer);
    modelID = api.OpenModel(data, {
      COORDINATE_TO_ORIGIN: true,   // handle large real-world coordinates
      USE_FAST_BOOLS:       false,  // more robust boolean evaluation
    });
  } catch (err) {
    throw new Error(`Cannot open IFC file: ${err.message ?? err}`);
  }

  emit('PROGRESS', { f: 0.08, label: 'Indexing element types…' });
  indexTypes();

  emit('PROGRESS', { f: 0.14, label: 'Indexing property sets…' });
  indexPropertySets();

  emit('PROGRESS', { f: 0.19, label: 'Streaming geometry…' });
  streamGeometry();

  emit('PROGRESS', { f: 0.97, label: 'Collecting metadata…' });
  emit('METADATA', { meta: readMetadata() });
  emit('COMPLETE', {});
}

// ─── GET_PROPS ────────────────────────────────────────────────────────────────
function handleGetProps(expressID) {
  emit('ELEMENT_PROPS', { info: readElementInfo(expressID) });
}

// ─── Type index ───────────────────────────────────────────────────────────────
function indexTypes() {
  idToLabel.clear();
  for (const { key, label } of TYPES) {
    const tc = WebIFC[key];
    if (tc == null) continue;
    const ids = api.GetLineIDsWithType(modelID, tc);
    for (let i = 0; i < ids.size(); i++) {
      const id = ids.get(i);
      if (!idToLabel.has(id)) idToLabel.set(id, label);
    }
  }
}

// ─── Property-set index ───────────────────────────────────────────────────────
function indexPropertySets() {
  idToPsets.clear();
  try {
    const relIds = api.GetLineIDsWithType(modelID, WebIFC.IFCRELDEFINESBYPROPERTIES);
    for (let i = 0; i < relIds.size(); i++) {
      const rel = api.GetLine(modelID, relIds.get(i), false);
      if (!rel?.RelatedObjects || !rel?.RelatingPropertyDefinition) continue;
      const psetID = rel.RelatingPropertyDefinition?.value;
      if (!psetID) continue;
      const objs = Array.isArray(rel.RelatedObjects)
        ? rel.RelatedObjects : [rel.RelatedObjects];
      for (const o of objs) {
        const id = o?.value;
        if (!id) continue;
        const arr = idToPsets.get(id) ?? [];
        arr.push(psetID);
        idToPsets.set(id, arr);
      }
    }
  } catch (e) {
    console.warn('[worker] Pset index error:', e.message);
  }
}

// ─── Geometry streaming ───────────────────────────────────────────────────────
function streamGeometry() {
  // Count total mesh groups for accurate progress reporting
  let total = 0;
  api.StreamAllMeshes(modelID, () => { total++; });

  let done    = 0;
  let batch   = [];
  let xfer    = [];   // Transferable buffers for this batch

  api.StreamAllMeshes(modelID, (ifcMesh) => {
    const eID   = ifcMesh.expressID;
    const label = idToLabel.get(eID) ?? 'Other';
    const pgs   = ifcMesh.geometries;

    for (let i = 0; i < pgs.size(); i++) {
      const entry = buildEntry(pgs.get(i), eID, label);
      if (!entry) continue;
      batch.push(entry);
      xfer.push(entry.positions.buffer, entry.normals.buffer, entry.indices.buffer);
    }

    done++;
    if ((batch.length >= BATCH_SZ || done === total) && batch.length > 0) {
      const f = 0.19 + (done / total) * 0.77;
      self.postMessage(
        { type: 'GEOMETRY_BATCH', payload: { meshes: batch, done, total, f } },
        xfer,
      );
      batch = [];
      xfer  = [];
    }
  });
}

/**
 * Convert one web-ifc placed geometry into a batch entry.
 * The TypedArrays will be transferred (not copied) to the main thread.
 */
function buildEntry(pg, eID, label) {
  const { geometryExpressID: gID, flatTransformation, color } = pg;

  const wg  = api.GetGeometry(modelID, gID);
  const v   = api.GetVertexArray(wg.GetVertexData(), wg.GetVertexDataSize());
  const idx = api.GetIndexArray(wg.GetIndexData(), wg.GetIndexDataSize());
  wg.delete();   // free WASM heap immediately

  if (!v?.length || !idx?.length) return null;

  // Deinterleave [x,y,z,nx,ny,nz] → separate position / normal arrays
  const vc  = v.length / STRIDE;
  const pos = new Float32Array(vc * 3);
  const nor = new Float32Array(vc * 3);
  for (let j = 0; j < vc; j++) {
    const b   = j * STRIDE;
    pos[j*3]   = v[b];   pos[j*3+1] = v[b+1]; pos[j*3+2] = v[b+2];
    nor[j*3]   = v[b+3]; nor[j*3+1] = v[b+4]; nor[j*3+2] = v[b+5];
  }

  return {
    eID,
    label,
    positions: pos,
    normals:   nor,
    indices:   new Uint32Array(idx),
    matrix:    Array.from(flatTransformation),   // column-major 4×4
    color:     { r: color.x, g: color.y, b: color.z, a: color.w },
  };
}

// ─── Metadata ─────────────────────────────────────────────────────────────────
function readMetadata() {
  const m = {
    projectName: 'Unknown', buildingName: '', siteName: '',
    description: '', storeys: [], elementCounts: {}, totalElements: 0,
  };

  getFirst(WebIFC.IFCPROJECT,  (l) => { m.projectName  = l.Name?.value ?? 'Unknown'; m.description = l.Description?.value ?? ''; });
  getFirst(WebIFC.IFCBUILDING, (l) => { m.buildingName  = l.Name?.value ?? ''; });
  getFirst(WebIFC.IFCSITE,     (l) => { m.siteName      = l.Name?.value ?? ''; });

  try {
    const sids = api.GetLineIDsWithType(modelID, WebIFC.IFCBUILDINGSTOREY);
    for (let i = 0; i < sids.size(); i++) {
      const s = api.GetLine(modelID, sids.get(i), false);
      m.storeys.push(s?.Name?.value ?? `Level ${i + 1}`);
    }
  } catch (_) {}

  // Count elements by category label
  const lc = new Map();
  for (const [, lbl] of idToLabel) lc.set(lbl, (lc.get(lbl) ?? 0) + 1);
  m.elementCounts = Object.fromEntries(lc);
  m.totalElements = [...lc.values()].reduce((a, b) => a + b, 0);
  return m;
}

function getFirst(typeConst, fn) {
  try {
    const ids = api.GetLineIDsWithType(modelID, typeConst);
    if (ids.size() > 0) fn(api.GetLine(modelID, ids.get(0), false));
  } catch (_) {}
}

// ─── Element info (on-demand for selection panel) ─────────────────────────────
function readElementInfo(expressID) {
  const info = {
    expressID,
    label:       idToLabel.get(expressID) ?? 'Unknown',
    name:        '', tag: '', objectType: '', globalId: '', description: '',
    propertySets: [],
  };

  // Basic IFC attributes
  try {
    const el = api.GetLine(modelID, expressID, false);
    if (el) {
      info.name        = el.Name?.value        ?? '';
      info.tag         = el.Tag?.value         ?? '';
      info.objectType  = el.ObjectType?.value  ?? '';
      info.globalId    = el.GlobalId?.value    ?? '';
      info.description = el.Description?.value ?? '';
    }
  } catch (_) {}

  // Property sets from the pre-built index
  for (const psetID of (idToPsets.get(expressID) ?? [])) {
    try {
      const pset = api.GetLine(modelID, psetID, false);
      if (!pset?.Name?.value || !pset?.HasProperties) continue;
      const refs = Array.isArray(pset.HasProperties)
        ? pset.HasProperties : [pset.HasProperties];
      const entries = {};
      for (const ref of refs) {
        const propID = typeof ref === 'object' ? ref.value : ref;
        if (!propID) continue;
        const prop = api.GetLine(modelID, propID, false);
        if (!prop?.Name?.value) continue;
        const val = prop.NominalValue?.value;
        if (val != null) entries[prop.Name.value] = String(val);
      }
      if (Object.keys(entries).length > 0)
        info.propertySets.push({ name: pset.Name.value, entries });
    } catch (_) {}
  }

  return info;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function resetState() {
  if (modelID !== null) { try { api.CloseModel(modelID); } catch (_) {} modelID = null; }
  idToLabel.clear();
  idToPsets.clear();
}

function emit(type, payload) {
  self.postMessage({ type, payload });
}
