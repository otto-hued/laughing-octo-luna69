// The shell: owns the headset session, the render loop, error capture and hot reload.
// Everything you see is in world.js, which can be swapped while the session keeps running.
// A change to this file or index.html needs the page itself reloaded, which ends the session.
import * as THREE from './vendor/three.module.min.js';

export const SHELL = 1;
const $ = id => document.getElementById(id);
const msg = t => {
  $('msg').textContent = t;
};

// colours go to the screen exactly as written
THREE.ColorManagement.enabled = false;

let world = null,
  prev = null,
  trial = 0,
  fails = 0,
  board = null;
const errors = [];
const log = (where, e) => {
  const text = `${where}: ${(e && e.message) || e}`;
  const same = errors.find(x => x.text === text);
  if (same) same.n++;
  else {
    errors.push({ text, n: 1 });
    if (errors.length > 20) errors.shift();
  }
  console.warn(text, (e && e.stack) || '');
  if (shell.mode === 'page') msg(text);
  world && world.onLog && world.onLog();
};
addEventListener('error', e => log('Error', e.error || e.message));
addEventListener('unhandledrejection', e => log('Error', e.reason));

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
});
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.debug.onShaderError = (gl, p, v, f) =>
  log(
    'Shader',
    (gl.getShaderInfoLog(v) || '') + (gl.getShaderInfoLog(f) || '') + (gl.getProgramInfoLog(p) || ''),
  );
renderer.domElement.addEventListener('webglcontextlost', () =>
  log('Graphics', 'context lost, reload the page'),
);
$('stage').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.03, 300);
const size = () => {
  if (renderer.xr.isPresenting) return;
  const w = innerWidth,
    h = innerHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
};
addEventListener('resize', size);
size();

const hands = [0, 1].map(i => {
  const c = renderer.xr.getController(i);
  c.userData.src = null;
  c.addEventListener('connected', e => {
    c.userData.src = e.data;
  });
  c.addEventListener('disconnected', () => {
    c.userData.src = null;
  });
  scene.add(c);
  return c;
});

const shell = {
  SHELL,
  THREE,
  renderer,
  scene,
  camera,
  hands, // the two controllers; userData.src is the live input source
  errors,
  log,
  mode: 'page',
  session: null,
  stats: { fps: 0, worst: 0, calls: 0, tris: 0 },
  reloading: false,
  note: '',
  reload: () => swap(),
  leave: () => shell.session && shell.session.end(),
};

// Load a fresh world.js and swap it in. The old one is kept until the new one has drawn 120 good frames.
async function swap(first) {
  if (shell.reloading) return;
  shell.reloading = true;
  shell.note = 'Loading the latest version…';
  world && world.onLog && world.onLog();
  let next = null;
  try {
    const m = await import(`./world.js?v=${Date.now()}`);
    if (m.NEEDS_SHELL > SHELL) throw Error('this version needs you to leave and reload the page');
    next = await m.create(shell, world ? world.getState() : first || null);
    if (prev) {
      prev.dispose();
      prev = null;
    }
    const old = world;
    if (old) {
      old.detach();
      prev = old;
    }
    world = next;
    world.attach();
    trial = prev ? 120 : 0;
    fails = 0;
    hideBoard();
    shell.note = !old
      ? ''
      : old.VERSION === m.VERSION
        ? `Still version ${m.VERSION}. A new upload can take a few minutes`
        : `Updated from ${old.VERSION} to ${m.VERSION}`;
    $('ver').textContent = `Version ${m.VERSION}`;
  } catch (e) {
    if (next && world !== next)
      try {
        next.dispose();
      } catch {}
    shell.note = world ? 'Update failed, still on the old version' : '';
    log('Load', e);
  }
  shell.reloading = false;
  world && world.onLog && world.onLog();
}
const drop = () => {
  const bad = world;
  world = prev;
  prev = null;
  trial = 0;
  fails = 0;
  try {
    bad.detach();
    bad.dispose();
  } catch {}
  if (world) {
    world.attach();
    shell.note = `Version ${bad.VERSION} failed, back on ${world.VERSION}`;
    world.onLog && world.onLog();
  } else showBoard();
};

// last resort if the only world crashes: a plain sign, and any trigger loads the code again
function showBoard() {
  hideBoard();
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#1a0f12';
  x.fillRect(0, 0, 1024, 512);
  x.fillStyle = '#ffd9cc';
  x.font = '500 44px Inter,sans-serif';
  x.fillText('The scene stopped. Pull a trigger to reload it.', 30, 70);
  x.font = '30px Inter,sans-serif';
  let y = 130;
  errors.slice(-4).forEach(e => {
    for (let i = 0; i < e.text.length && y < 490; i += 62) {
      x.fillText(e.text.slice(i, i + 62), 30, y);
      y += 38;
    }
  });
  board = new THREE.Mesh(
    new THREE.PlaneGeometry(1.2, 0.6),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c) }),
  );
  const p = new THREE.Vector3(0, 0, -1.4).applyQuaternion(camera.quaternion).add(camera.position);
  board.position.copy(p);
  board.lookAt(camera.position);
  scene.add(board);
  hands.forEach(h => h.addEventListener('selectstart', retry));
}
function hideBoard() {
  if (!board) return;
  scene.remove(board);
  board.material.map.dispose();
  board.material.dispose();
  board.geometry.dispose();
  board = null;
  hands.forEach(h => h.removeEventListener('selectstart', retry));
}
const retry = () => swap();

let last = 0,
  n = 0,
  acc = 0,
  worst = 0;
renderer.setAnimationLoop((t, frame) => {
  const ms = last ? t - last : 0;
  last = t;
  n++;
  acc += ms;
  if (ms > worst) worst = ms;
  if (acc >= 1000) {
    shell.stats.fps = Math.round((n * 1000) / acc);
    shell.stats.worst = Math.round(worst);
    n = acc = worst = 0;
  }
  if (world)
    try {
      world.update(Math.min(0.1, ms / 1000), frame, t);
      fails = 0;
      if (trial && !--trial && prev) {
        prev.dispose();
        prev = null;
      }
    } catch (e) {
      log('Frame', e);
      if (++fails >= 3) drop();
    }
  renderer.render(scene, camera);
  shell.stats.calls = renderer.info.render.calls;
  shell.stats.tris = renderer.info.render.triangles;
});

const KIND = { vr: 'immersive-vr', ar: 'immersive-ar' };
async function enter(mode) {
  try {
    const s = await navigator.xr.requestSession(KIND[mode], {
      requiredFeatures: ['local-floor'],
      optionalFeatures: mode === 'ar' ? ['layers', 'hit-test'] : ['layers'],
    });
    s.addEventListener('end', () => {
      shell.mode = 'page';
      shell.session = null;
      scene.background = null;
      size();
      world && world.setMode('page');
      msg('');
    });
    shell.session = s;
    shell.mode = mode;
    renderer.xr.setFoveation(0.5);
    await renderer.xr.setSession(s);
    // hold a steady 72 instead of missing the Quest 2 default of 90
    if (s.supportedFrameRates && s.updateTargetFrameRate && Array.from(s.supportedFrameRates).includes(72))
      s.updateTargetFrameRate(72).catch(e => log('Frame rate', e));
    world && world.setMode(mode);
  } catch (e) {
    if (shell.session) shell.session.end().catch(() => {});
    shell.mode = 'page';
    log('Could not start', e);
  }
}
$('vr').addEventListener('click', () => enter('vr'));
$('ar').addEventListener('click', () => enter('ar'));

await swap();
if (world) msg('');
if (!world); // the message already says what went wrong
else if (!navigator.xr)
  msg(
    isSecureContext
      ? 'This browser cannot open VR. Open this page in the Quest Browser on the headset.'
      : 'VR needs an https:// address.',
  );
else {
  const [v, a] = await Promise.all(
    Object.values(KIND).map(k => navigator.xr.isSessionSupported(k).catch(() => false)),
  );
  $('vr').disabled = !v;
  $('ar').disabled = !a;
  if (!v && !a) msg('No headset found. Open this page in the Quest Browser on the headset.');
}
// a handle for tests and for poking about in the browser console
window.__shell = shell;
Object.defineProperty(shell, 'world', { get: () => world });

import('./about.js' + new URL(import.meta.url).search).then(m => m.fill($('routes'), $('tally')));
