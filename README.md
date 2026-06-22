# IFC Viewer

A browser-based BIM model viewer built with [web-ifc](https://github.com/IFCjs/web-ifc) (WebAssembly) and [Three.js](https://threejs.org/).
No server-side processing — IFC files are parsed entirely in the browser.

## Features

- Upload and parse **IFC 2x3 / IFC 4** files directly in the browser via WebAssembly
- Real-time 3D rendering with **Three.js** (orbit, pan, zoom)
- **Project metadata** panel (name, element counts by type)
- **Element type filters** — toggle visibility of Walls, Doors, Slabs, Columns, etc.
- **Element selection** — click any element to see its IFC properties
- Loading indicator with per-stage progress
- Error handling for invalid or unreadable files

## Project Structure

```
ifc/
├── index.html          Main HTML shell
├── styles.css          Dark-theme UI styles
└── js/
    ├── app.js          Application controller (entry point)
    ├── scene.js        Three.js scene, camera, controls, raycaster
    ├── ifc-loader.js   web-ifc WASM wrapper — parses IFC → Three.js meshes
    └── ui.js           DOM helpers (loading, filters, metadata, selection)
```

**External dependencies (CDN — no install needed):**

| Library | Version | Purpose |
|---|---|---|
| [web-ifc](https://github.com/IFCjs/web-ifc) | 0.0.51 | IFC parser (WASM) |
| [Three.js](https://threejs.org/) | r152 | 3D rendering |
| Three.js OrbitControls | r152 | Camera navigation |

## Running Locally

You **must** serve the files over HTTP (not `file://`) because browsers block
WASM and ES-module cross-origin requests from the filesystem.

### Option 1 — Python (no install)

```bash
cd ifc
python3 -m http.server 8080
# open http://localhost:8080
```

### Option 2 — Node.js `serve`

```bash
npx serve ifc
# open the URL printed in the terminal
```

### Option 3 — VS Code Live Server

Install the **Live Server** extension, right-click `index.html` → *Open with Live Server*.

### Option 4 — Node.js `http-server`

```bash
npm install -g http-server
http-server ifc -p 8080
# open http://localhost:8080
```

## Usage

1. Open the app in your browser.
2. Click **Upload IFC File** and choose an `.ifc` file.
3. Wait for the WASM engine to parse the file (progress shown).
4. Interact with the model:
   - **Orbit** — left-click drag
   - **Pan** — right-click drag
   - **Zoom** — scroll wheel
   - **Select element** — left-click on any surface
5. Use the **Element Filters** toggles in the sidebar to show/hide element types.
6. The **Selected Element** panel shows IFC properties of the picked element.

## Performance Notes

- First load includes a WASM binary download (~5 MB) — cached after that.
- Large IFC files (>50 MB, thousands of elements) may take 10–30 seconds to stream geometry.
- The viewer creates one `THREE.Mesh` per placed geometry for full raycasting support.
  For very large models you may want to merge geometries by material to reduce draw calls.

## Browser Requirements

- Chrome 90+, Firefox 90+, Safari 15+, Edge 90+
- WebAssembly support (enabled by default in all modern browsers)
- WebGL 1.0 or higher
