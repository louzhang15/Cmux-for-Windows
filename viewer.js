// Draws one 3D model file. The pane that holds this page sends the file's bytes in a message.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(devicePixelRatio);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
// Lighter behind the model than at the edges, so a part in a dark color still stands out.
const backdrop = Object.assign(document.createElement('canvas'), { width: 512, height: 512 });
const paint = backdrop.getContext('2d');
const glow = paint.createRadialGradient(256, 256, 0, 256, 256, 360);
glow.addColorStop(0, '#56657a');
glow.addColorStop(1, '#161b22');
paint.fillStyle = glow;
paint.fillRect(0, 0, 512, 512);
scene.background = new THREE.CanvasTexture(backdrop);
scene.background.colorSpace = THREE.SRGBColorSpace;
const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1e6);
const light = new THREE.DirectionalLight(0xffffff, 2.2);
camera.add(light); // The light follows the view, so no side of the part is black.
scene.add(camera, new THREE.AmbientLight(0xffffff, 0.9));
const controls = new OrbitControls(camera, renderer.domElement);
const draw = () => renderer.render(scene, camera);
controls.addEventListener('change', draw);
new ResizeObserver(() => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / Math.max(innerHeight, 1);
  camera.updateProjectionMatrix();
  draw();
}).observe(document.body);

const plain = () => new THREE.MeshStandardMaterial({ color: 0x9fb4cc, metalness: 0.1, roughness: 0.6, side: THREE.DoubleSide });
let reading; // the worker that is reading a STEP file

// A large STEP file takes over ten seconds to read. In a worker the app's window keeps reacting meanwhile.
async function step(data) {
  reading?.terminate(); // A newer file replaces one that is still being read.
  const worker = (reading = new Worker('node_modules/occt-import-js/dist/occt-import-js-worker.js'));
  const r = await new Promise((resolve, reject) => {
    worker.onmessage = (e) => resolve(e.data);
    worker.onerror = (e) => reject(new Error(e.message || 'The STEP reader could not start.'));
    worker.postMessage({ format: 'step', buffer: new Uint8Array(data), params: null });
  }).finally(() => worker.terminate()); // Ended each time, which also frees the memory a large file took.
  if (!r.success) throw new Error('This STEP file could not be read.');
  const group = new THREE.Group();
  for (const m of r.meshes) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal) g.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    else g.computeVertexNormals();
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(m.index.array), 1));
    const material = plain();
    if (m.color) material.color.setRGB(...m.color);
    group.add(new THREE.Mesh(g, material));
  }
  return group;
}

const READERS = {
  stl: (data) => new THREE.Mesh(new STLLoader().parse(data), plain()),
  '3mf': (data) => new ThreeMFLoader().parse(data),
  obj: (data) => new OBJLoader().parse(new TextDecoder().decode(data)),
  glb: (data) => new GLTFLoader().parseAsync(data, '').then((g) => g.scene),
  gltf: (data) => new GLTFLoader().parseAsync(data, '').then((g) => g.scene),
  step,
  stp: step,
};
const Z_UP = ['stl', '3mf', 'step', 'stp']; // CAD and printing files point Z up, the screen points Y up.

let shown;
let latest = 0;
async function show({ name, data, keepView }) {
  const ext = name.split('.').pop().toLowerCase();
  const mine = ++latest;
  const model = await READERS[ext](data);
  if (mine !== latest) return null; // A newer file was asked for while this one was read.
  if (Z_UP.includes(ext)) model.rotation.x = -Math.PI / 2;
  let triangles = 0;
  model.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.getAttribute('normal')) o.geometry.computeVertexNormals();
    if (ext === 'obj') o.material = plain();
    triangles += (o.geometry.index || o.geometry.getAttribute('position')).count / 3;
  });
  if (shown) scene.remove(shown);
  scene.add((shown = model));
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  if (!keepView) {
    const center = box.getCenter(new THREE.Vector3());
    const reach = Math.max(size.length(), 1e-6);
    controls.target.copy(center);
    camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1).normalize().multiplyScalar(reach * 1.4 * Math.max(1, innerHeight / Math.max(innerWidth, 1)))); // further away in a narrow pane, so the whole model shows
    camera.near = reach / 1000;
    camera.far = reach * 100;
    camera.updateProjectionMatrix();
    controls.update();
  }
  draw();
  // Width, depth and height as the file gives them, before the turn to the screen's axes.
  const dims = Z_UP.includes(ext) ? [size.x, size.z, size.y] : [size.x, size.y, size.z];
  return { triangles: Math.round(triangles), size: dims.map((n) => Math.round(n * 100) / 100) };
}

addEventListener('message', async (e) => {
  if (e.source !== parent) return;
  try {
    const result = await show(e.data);
    if (result) parent.postMessage({ model: e.data.name, ...result }, '*');
  } catch (err) {
    parent.postMessage({ model: e.data.name, error: String(err.message || err) }, '*');
  }
});
parent.postMessage({ ready: true }, '*');
