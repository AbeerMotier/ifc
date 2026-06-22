/**
 * scene.js — Three.js scene, camera, renderer, controls, lighting, raycasting.
 * The rest of the app talks to this module; it never imports from app.js.
 */
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.152.2/build/three.module.js';
import { OrbitControls } from 'https://cdn.jsdelivr.net/npm/three@0.152.2/examples/jsm/controls/OrbitControls.js';

export class IFCScene {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this._canvas    = canvas;
    this._meshes    = [];        // all selectable Three.Mesh objects
    this._selected  = null;      // currently highlighted mesh
    this._highlight = null;      // ephemeral highlight material

    this._initRenderer();
    this._initScene();
    this._initCamera();
    this._initLighting();
    this._initControls();
    this._initGrid();

    this._raycaster = new THREE.Raycaster();
    this._pointer   = new THREE.Vector2();

    window.addEventListener('resize', this._onResize.bind(this));
    this._animate();
  }

  // ── Private initialisation ───────────────────────────────────────────

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas:    this._canvas,
      antialias: true,
      alpha:     false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.shadowMap.enabled = false; // shadows are expensive for BIM scale
    this._resize();
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d1021);
    // Subtle fog helps depth perception on large models
    this.scene.fog = new THREE.Fog(0x0d1021, 200, 800);
  }

  _initCamera() {
    const { width, height } = this._viewportSize();
    this.camera = new THREE.PerspectiveCamera(50, width / height, 0.05, 2000);
    this.camera.position.set(20, 20, 20);
    this.camera.lookAt(0, 0, 0);
  }

  _initLighting() {
    // Ambient base
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.55));

    // Primary directional (north-west-high)
    const sun = new THREE.DirectionalLight(0xfff4e0, 0.9);
    sun.position.set(30, 60, 30);
    this.scene.add(sun);

    // Fill light from opposite side
    const fill = new THREE.DirectionalLight(0xd0e8ff, 0.3);
    fill.position.set(-20, 20, -20);
    this.scene.add(fill);

    // Subtle hemisphere for sky/ground gradient
    this.scene.add(new THREE.HemisphereLight(0x8ab4f8, 0x3d2b1f, 0.25));
  }

  _initControls() {
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping   = true;
    this.controls.dampingFactor   = 0.06;
    this.controls.minDistance     = 0.5;
    this.controls.maxDistance     = 1500;
    this.controls.screenSpacePanning = true;
    // Limit vertical rotation so the model never flips upside-down
    this.controls.maxPolarAngle = Math.PI * 0.9;
  }

  _initGrid() {
    const grid = new THREE.GridHelper(100, 100, 0x2a2f47, 0x1e2238);
    grid.position.y = 0;
    this.scene.add(grid);
    this._grid = grid;
  }

  // ── Animation loop ────────────────────────────────────────────────────

  _animate() {
    this._rafID = requestAnimationFrame(this._animate.bind(this));
    this.controls.update();
    this.renderer.render(this.scene, this.camera);

    // Track FPS for the stats overlay
    const now = performance.now();
    if (!this._lastFrame) this._lastFrame = now;
    const dt = now - this._lastFrame;
    this._lastFrame = now;
    if (this.onFrame) this.onFrame(dt > 0 ? 1000 / dt : 0);
  }

  // ── Resize ────────────────────────────────────────────────────────────

  _viewportSize() {
    return {
      width:  this._canvas.clientWidth  || this._canvas.parentElement?.clientWidth  || window.innerWidth,
      height: this._canvas.clientHeight || this._canvas.parentElement?.clientHeight || window.innerHeight,
    };
  }

  _resize() {
    const { width, height } = this._viewportSize();
    this.renderer.setSize(width, height, false);
  }

  _onResize() {
    const { width, height } = this._viewportSize();
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  // ── Public mesh management ─────────────────────────────────────────────

  addMesh(mesh) {
    this.scene.add(mesh);
    this._meshes.push(mesh);
  }

  /** Remove all IFC meshes and free GPU resources. */
  clearMeshes() {
    this._clearSelection();
    for (const m of this._meshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      // materials may be shared; dispose only if we own them exclusively
    }
    this._meshes = [];
  }

  get meshCount() { return this._meshes.length; }

  /**
   * Fit camera so the entire loaded model is visible.
   * Shifts the grid to the bottom of the bounding box too.
   */
  fitCameraToModel() {
    if (this._meshes.length === 0) return;

    const box    = new THREE.Box3();
    const tmp    = new THREE.Box3();
    for (const m of this._meshes) {
      m.geometry.computeBoundingBox();
      tmp.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
      box.union(tmp);
    }

    const center = box.getCenter(new THREE.Vector3());
    const size   = box.getSize(new THREE.Vector3());
    const diag   = Math.max(size.x, size.y, size.z, 1);

    // Place camera at comfortable viewing distance
    const dist = diag * 1.6;
    this.camera.position.set(
      center.x + dist * 0.6,
      center.y + dist * 0.6,
      center.z + dist * 0.6,
    );
    this.controls.target.copy(center);
    this.controls.update();

    // Adjust grid to model floor level
    this._grid.position.y = box.min.y;

    // Fog far plane proportional to model size
    this.scene.fog.near = diag * 5;
    this.scene.fog.far  = diag * 30;
  }

  // ── Raycasting / Selection ─────────────────────────────────────────────

  /**
   * Returns the expressID of the mesh under the pointer, or null.
   * @param {PointerEvent} event
   * @returns {number|null}
   */
  pick(event) {
    const rect = this._canvas.getBoundingClientRect();
    this._pointer.x =  ((event.clientX - rect.left) / rect.width)  * 2 - 1;
    this._pointer.y = -((event.clientY - rect.top)  / rect.height) * 2 + 1;

    this._raycaster.setFromCamera(this._pointer, this.camera);
    const hits = this._raycaster.intersectObjects(this._meshes, false);
    if (hits.length === 0) return null;
    return hits[0].object.userData.expressID ?? null;
  }

  /**
   * Highlight all meshes belonging to the given expressID.
   * Pass null to clear the current selection.
   * @param {number|null} expressID
   */
  selectByExpressID(expressID) {
    this._clearSelection();
    if (expressID === null) return;

    this._selected = expressID;
    this._highlight = new THREE.MeshLambertMaterial({
      color:       0xff7b2c,
      emissive:    0xff4400,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity:     0.85,
      side:        THREE.DoubleSide,
    });

    for (const m of this._meshes) {
      if (m.userData.expressID === expressID) {
        m.userData._savedMaterial = m.material;
        m.material = this._highlight;
      }
    }
  }

  _clearSelection() {
    if (this._selected === null) return;
    for (const m of this._meshes) {
      if (m.userData._savedMaterial) {
        m.material = m.userData._savedMaterial;
        delete m.userData._savedMaterial;
      }
    }
    if (this._highlight) {
      this._highlight.dispose();
      this._highlight = null;
    }
    this._selected = null;
  }

  // ── Type visibility filtering ──────────────────────────────────────────

  /**
   * @param {Set<number>} expressIDs   all IDs belonging to a type category
   * @param {boolean}     visible
   */
  setVisibilityForIDs(expressIDs, visible) {
    for (const m of this._meshes) {
      if (expressIDs.has(m.userData.expressID)) {
        m.visible = visible;
      }
    }
  }
}
