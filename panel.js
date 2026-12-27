// A flat panel drawn on a canvas, with buttons that a controller ray can press.
import * as THREE from './vendor/three.module.min.js';
export const text = (
  x,
  t,
  X,
  Y,
  size,
  color,
  align = 'left',
  dx = 0,
  weight = '400',
  font = 'Inter,system-ui,sans-serif',
) => {
  x.font = `${weight} ${size}px ${font}`;
  x.textAlign = align;
  x.fillStyle = color;
  x.fillText(t, X + dx, Y);
};
export const wrap = (x, t, w, size) => {
  x.font = `400 ${size}px Inter,system-ui,sans-serif`;
  const out = [];
  let l = '';
  for (let q of t.split(' ')) {
    while (x.measureText(q).width > w) {
      let n = q.length;
      while (x.measureText(q.slice(0, n)).width > w) n--;
      if (l) {
        out.push(l);
        l = '';
      }
      out.push(q.slice(0, n));
      q = q.slice(n);
    }
    const n = l ? l + ' ' + q : q;
    if (x.measureText(n).width > w) {
      out.push(l);
      l = q;
    } else l = n;
  }
  if (l) out.push(l);
  return out;
};
export class Panel {
  constructor(W, H, width) {
    this.W = W;
    this.H = H;
    this.w = width;
    this.u = width / W;
    this.h = H * this.u;
    this.k = 1;
    this.buttons = [];
    this.c = document.createElement('canvas');
    this.c.width = W;
    this.c.height = H;
    this.x = this.c.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.c);
    this.tex.generateMipmaps = false;
    this.tex.minFilter = THREE.LinearFilter;
    this.geo = new THREE.PlaneGeometry(this.w, this.h);
    this.mat = new THREE.MeshBasicMaterial({
      map: this.tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.renderOrder = 30;
    this.hg = new THREE.PlaneGeometry(1, 1);
    this.hm = new THREE.MeshBasicMaterial({
      color: '#f2c879',
      transparent: true,
      opacity: 0.2,
      depthTest: false,
      depthWrite: false,
    });
    this.hl = new THREE.Mesh(this.hg, this.hm);
    this.hl.renderOrder = 31;
    this.hl.visible = false;
    this.g = new THREE.Group();
    this.g.add(this.mesh, this.hl);
  }
  // canvas pixels per layout unit; true if that changed, and everything then has to be painted again
  setDensity(k) {
    if (this.k === k) return false;
    this.k = k;
    this.c.width = Math.round(this.W * k);
    this.c.height = Math.round(this.H * k);
    this.x.setTransform(k, 0, 0, k, 0, 0);
    this.tex.dispose(); // the texture on the graphics chip has a fixed size
    return true;
  }
  setOrder(n) {
    this.mesh.renderOrder = n;
    this.hl.renderOrder = n + 1;
  }
  clear() {
    const x = this.x;
    x.clearRect(0, 0, this.W, this.H);
    x.fillStyle = 'rgba(12,18,36,.95)';
    x.beginPath();
    x.roundRect(0, 0, this.W, this.H, 28);
    x.fill();
    return x;
  }
  drawButtons() {
    this.buttons.forEach(b => {
      if (b.drag) return;
      const x = this.x;
      if (b.plain) {
        text(x, b.label, b.x, b.y + b.h / 2 + b.size * 0.35, b.size, '#9aa3b8');
        return;
      }
      x.beginPath();
      x.roundRect(b.x, b.y, b.w, b.h, b.flat ? 12 : b.h / 2);
      x.fillStyle = b.flat
        ? 'rgba(255,255,255,.05)'
        : b.accent
          ? 'rgba(242,200,121,.18)'
          : 'rgba(255,255,255,.08)';
      x.fill();
      if (!b.flat) {
        x.strokeStyle = b.accent ? '#f2c879' : 'rgba(255,255,255,.28)';
        x.lineWidth = 2;
        x.stroke();
      }
      const m = b.x + b.w / 2,
        y = b.y + b.h / 2;
      if (b.sub) {
        text(x, b.sub, m, y - 14, 22, '#9aa3b8', 'center');
        text(x, b.label, m, y + 26, 32, '#f2c879', 'center', 0, '500');
      } else {
        const s = b.size || 32;
        text(x, b.label, m, y + s * 0.35, s, b.accent ? '#f2c879' : '#ece6da', 'center', 0, '500');
      }
    });
  }
  done() {
    this.tex.needsUpdate = true;
  }
  // where the ray meets the panel, in layout units, and how many metres away; a drag keeps going past the edge
  hit(ray, loose) {
    this.mesh.updateWorldMatrix(true, false);
    const i = new THREE.Matrix4().copy(this.mesh.matrixWorld).invert(),
      o = ray.ray.origin.clone().applyMatrix4(i),
      d = ray.ray.direction.clone().transformDirection(i);
    if (d.z >= -1e-4 || o.z <= 0) return null;
    const t = -o.z / d.z,
      X = (o.x + d.x * t) / this.u + this.W / 2,
      Y = this.H / 2 - (o.y + d.y * t) / this.u;
    if (!loose && (X < 0 || Y < 0 || X > this.W || Y > this.H)) return null;
    return {
      x: X,
      y: Y,
      d: t * this.mesh.matrixWorld.getMaxScaleOnAxis(),
      b: this.buttons.find(b => X >= b.x && X <= b.x + b.w && Y >= b.y && Y <= b.y + b.h) || null,
    };
  }
  hover(b) {
    this.hl.visible = !!b;
    if (b) {
      this.hl.position.set(
        (b.x + b.w / 2 - this.W / 2) * this.u,
        (this.H / 2 - b.y - b.h / 2) * this.u,
        0.001,
      );
      this.hl.scale.set(b.w * this.u, b.h * this.u, 1);
    }
  }
  dispose() {
    this.tex.dispose();
    this.geo.dispose();
    this.mat.dispose();
    this.hg.dispose();
    this.hm.dispose();
  }
}
