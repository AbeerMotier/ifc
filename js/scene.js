/**
 * scene.js — Three.js scene, camera, lighting, controls, and interaction.
 * Designed for BIM-scale models (metres, possibly thousands of elements).
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.152.2/build/three.module.js';
import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.152.2/examples/jsm/controls/OrbitControls.js';

export class IFCScene {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this._canvas      = canvas;
    this._meshes      = [];       // all scene meshes (no groups — baked transforms)
    this._selectedID  = null;     // currently selected expressID
    this._hlMaterial  = null;     // shared highlight material
    this._wireframe   = false;
    this._explodeFactor = 0;
    this._modelCenter = new THREE.Vector3();
    this._elementCentroids = new Map(); // expressID → Vector3 (lazy)

    this._build();
    window.addEventListener('resize', this._onResize.bind(this));
    this._rafID = requestAnimationFrame(this._loop.bind(this));
  }

  // ── Construction ────────────────────────────────────────────────────────────

  _build() {
    // Renderer
    this.renderer = new THREE.WebGLRenderer({ canvas: this._canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.setSize(this._w(), this._h(), false);

    // Scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d1021);

    // Camera
    this.camera = new THREE.PerspectiveCamera(48, this._w() / this._h(), 0.05, 3000);
    this.camera.position.set(25, 25, 25);

    // Lighting
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.5));
    const sun = new THREE.DirectionalLight(0xfff4e0, 0.85);
    sun.position.set(50, 100, 50);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xc8deff, 0.3);
    fill.position.set(-30, 20, -40);
    this.scene.add(fill);
    this.scene.add(new THREE.HemisphereLight(0x8ab4f8, 0x3d2b1f, 0.2));

    // Grid (shifted to floor level after model loads)
    this._grid = new THREE.GridHelper(200, 200, 0x252b42, 0x1a1f33);
    this.scene.add(this._grid);

    // Controls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping   = true;
    this.controls.dampingFactor   = 0.06;
    this.controls.minDistance     = 0.2;
    this.controls.maxDistance     = 2000;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle   = Math.PI * 0.92;

    // Raycaster
    this._ray = new THREE.Raycaster();
    this._ray.firstHitOnly = true;   // faster for large meshes
    this._ptr = new THREE.Vector2();

    // Shared highlight material (orange)
    this._hlMaterial = new THREE.MeshLambertMaterial({
      color:     0xff7b2c,
      emissive:  0xff4400,
      emissiveIntensity: 0.4,
      transparent: true,
      opacity:   0.88,
      side:      THREE.DoubleSide,
      depthTest: true,
    });
  }

  // ── Render loop ─────────────────────────────────────────────────────────────

  _loop() {
    this._rafID = requestAnimationFrame(this._loop.bind(this));
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    if (this.onFrame) {
      const now = performance.now();
      if (this._lastT) this.onFrame(1000 / (now - this._lastT));
      this._lastT = now;
    }
  }

  // ── Mesh management ──────────────────────────────────────────────────────────

  addMesh(mesh) {
    this.scene.add(mesh);
    this._meshes.push(mesh);
  }

  clearMeshes() {
    this._clearSelection();
    for (const m of this._meshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      // materials are shared; dispose happens in the loader's material cache
    }
    this._meshes = [];
    this._elementCentroids.clear();
    this._explodeFactor = 0;
  }

  get meshCount() { return this._meshes.length; }

  // ── Camera helpers ───────────────────────────────────────────────────────────

  /** Auto-fit camera to enclose all loaded meshes. */
  fitCamera() {
    if (this._meshes.length === 0) return;
    const box = this._modelBBox();
    const ctr  = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const diag = Math.max(size.x, size.y, size.z, 1);

    this._modelCenter.copy(ctr);
    this._grid.position.y = box.min.y;

    const dist = diag * 1.65;
    this.camera.position.set(ctr.x + dist * 0.6, ctr.y + dist * 0.6, ctr.z + dist * 0.6);
    this.camera.near = diag / 1000;
    this.camera.far  = diag * 50;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(ctr);
    this.controls.update();
  }

  /**
   * Jump to a named preset view.
   * @param {'front'|'back'|'top'|'right'|'iso'} preset
   */
  setView(preset) {
    const box  = this._modelBBox();
    const ctr  = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const d    = Math.max(size.x, size.y, size.z, 1) * 1.5;

    const views = {
      front: [ctr.x,        ctr.y,        ctr.z + d],
      back:  [ctr.x,        ctr.y,        ctr.z - d],
      top:   [ctr.x,        ctr.y + d,    ctr.z + 0.001],
      right: [ctr.x + d,    ctr.y,        ctr.z],
      iso:   [ctr.x + d*0.7, ctr.y + d*0.7, ctr.z + d*0.7],
    };
    const [x, y, z] = views[preset] ?? views.iso;

    this.camera.position.set(x, y, z);
    this.controls.target.copy(ctr);
    this.controls.update();
  }

  // ── Wireframe toggle ─────────────────────────────────────────────────────────

  toggleWireframe() {
    this._wireframe = !this._wireframe;
    for (const m of this._meshes) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (mat !== this._hlMaterial) mat.wireframe = this._wireframe;
      }
    }
    return this._wireframe;
  }

  // ── Explode view ──────────────────────────────────────────────────────────────

  /**
   * Push elements away from the model centroid along their local outward direction.
   * @param {number} factor  0 = original positions, 1 = full explode
   */
  setExplode(factor) {
    this._explodeFactor = factor;
    const ctr = this._modelCenter;

    for (const m of this._meshes) {
      let centroid = this._elementCentroids.get(m.userData.expressID);
      if (!centroid) {
        m.geometry.computeBoundingBox();
        centroid = m.geometry.boundingBox.getCenter(new THREE.Vector3());
        this._elementCentroids.set(m.userData.expressID, centroid.clone());
      }
      const dir  = centroid.clone().sub(ctr);
      const dist = dir.length();
      if (dist > 0.001) {
        dir.normalize().multiplyScalar(factor * dist * 1.2);
        m.position.copy(dir);
      }
    }
  }

  // ── Screenshot ───────────────────────────────────────────────────────────────

  /** Returns a PNG data-URL of the current frame. */
  screenshot() {
    this.renderer.render(this.scene, this.camera);
    return this._canvas.toDataURL('image/png');
  }

  // ── Raycasting / Selection ───────────────────────────────────────────────────

  /**
   * Returns the expressID of the element under the pointer, or null.
   * @param {PointerEvent} e
   */
  pick(e) {
    const rect = this._canvas.getBoundingClientRect();
    this._ptr.x =  ((e.clientX - rect.left) / rect.width)  * 2 - 1;
    this._ptr.y = -((e.clientY - rect.top)  / rect.height) * 2 + 1;
    this._ray.setFromCamera(this._ptr, this.camera);
    const hits = this._ray.intersectObjects(this._meshes, false);
    return hits.length > 0 ? (hits[0].object.userData.expressID ?? null) : null;
  }

  /**
   * Highlight all meshes with the given expressID.
   * Pass null to clear the current selection.
   */
  selectByExpressID(id) {
    this._clearSelection();
    if (id === null) return;
    this._selectedID = id;
    for (const m of this._meshes) {
      if (m.userData.expressID === id) {
        m.userData._mat = m.material;
        m.material = this._hlMaterial;
      }
    }
  }

  _clearSelection() {
    if (this._selectedID === null) return;
    for (const m of this._meshes) {
      if (m.userData._mat) {
        m.material = m.userData._mat;
        delete m.userData._mat;
      }
    }
    this._selectedID = null;
  }

  // ── Visibility (type filter) ─────────────────────────────────────────────────

  /** @param {Set<number>} expressIDs */
  setVisibilityForIDs(expressIDs, visible) {
    for (const m of this._meshes) {
      if (expressIDs.has(m.userData.expressID)) m.visible = visible;
    }
  }

  // ── Resize ───────────────────────────────────────────────────────────────────

  _onResize() {
    const w = this._w(), h = this._h();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  _w() { return this._canvas.parentElement?.clientWidth  || window.innerWidth;  }
  _h() { return this._canvas.parentElement?.clientHeight || window.innerHeight; }

  _modelBBox() {
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    for (const m of this._meshes) {
      m.geometry.computeBoundingBox();
      tmp.copy(m.geometry.boundingBox).translate(m.position);
      box.union(tmp);
    }
    return box;
  }
}
