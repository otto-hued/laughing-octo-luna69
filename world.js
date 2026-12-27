// The world: scene, in-headset controls and interaction. Loaded by app.js, which can swap in
// a new copy of this file while the headset session keeps running.
import * as THREE from './vendor/three.module.min.js';
// data and panel code carry the same query string, so a reload refreshes them too
const Q = new URL(import.meta.url).search;
const { Panel, text, wrap } = await import('./panel.js' + Q);
const {
  routes,
  CLOSED,
  EAST,
  NORTH,
  NOW,
  SOUTH,
  TIME_SCALES,
  TOP,
  UNIT,
  WEST,
  climb: climbHeight,
  formatBandwidth,
  formatCost,
  formatElapsed,
  formatInterval,
  formatPacket,
  formatSpeed,
  formatTime,
  formatYear,
  heightToYear,
  toX,
  toZ,
  yearToHeight,
} = await import('./scales.js' + Q);

const { labelShader, lineShader, packetShader, solidShader } = await import('./shaders.js' + Q);

export const VERSION = '0.3.0';
export const NEEDS_SHELL = 1;

const ROUTE_COUNT = routes.length;
const NEVER_FADES = ROUTE_COUNT; // the extra slot in the fade table, always 1
const MAX_PACKETS = 24; // more packets than this in flight shows as a solid beam
// Sizes of the world, in metres per scene unit
const SCALE_INSIDE = 0.0038; // VR, about six metres wide
const SCALE_OVERVIEW = 0.0018; // VR, stepped back
const SCALE_TABLETOP = 0.5 / ((EAST - WEST) * UNIT); // passthrough, half a metre wide

const PANEL_DISTANCE = 0.92; // metres, where a panel at its normal size sits

const vec = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const UP = vec(0, 1, 0);

export async function create(shell, saved) {
  const { scene, camera, hands } = shell;
  const coast = await fetch(new URL('coast.json' + Q, import.meta.url)).then(r => {
    if (!r.ok) throw Error('coast.json ' + r.status);
    return r.json();
  });
  await Promise.all(
    ['500 40px Inter', '400 40px Inter', '600 40px "Cormorant Garamond"'].map(f => document.fonts.load(f)),
  ).catch(() => {});

  const state = Object.assign(
    {
      year: 1000,
      rate: 9,
      playing: true,
      sim: 0,
      selected: -1,
      ride: false,
      inside: true,
      dim: false,
      flow: false, // the map stays put and time slides through it, instead of the map moving through time
      placed: false,
      panel: true,
      notes: false,
      pose: null,
    },
    saved,
  );
  let mode = 'page',
    glass = (TOP * state.year) / 1000,
    hovered = -1,
    disposed = false;
  const disposables = [],
    own = o => {
      disposables.push(o);
      return o;
    };
  const world = new THREE.Group(),
    extras = new THREE.Group(); // the cube; and what stays with the person
  const uniforms = {
    fade: { value: new Float32Array(ROUTE_COUNT + 1).fill(1) },
    sent: { value: new Float32Array(ROUTE_COUNT) },
    returned: { value: new Float32Array(ROUTE_COUNT) },
    beam: { value: new Float32Array(ROUTE_COUNT) },
    highlight: { value: -1 },
    boost: { value: 1 },
  };

  // ---------- fixed geometry, merged by kind so the whole cube is a handful of draws ----------
  const lines = { p: [], c: [], r: [] };
  const col = new THREE.Color();
  const seg = (a, b, c, op, r) => {
    col.set(c);
    lines.p.push(a.x, a.y, a.z, b.x, b.y, b.z);
    for (let i = 0; i < 2; i++) {
      lines.c.push(col.r, col.g, col.b, op);
      lines.r.push(r);
    }
  };
  const poly = (pts, c, op, r = NEVER_FADES) => {
    for (let i = 1; i < pts.length; i++) seg(pts[i - 1], pts[i], c, op, r);
  };
  const dash = (pts, c, op, r, on = 6) => {
    let d = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1],
        b = pts[i],
        span = a.distanceTo(b);
      let t = 0;
      while (t < span) {
        const phase = d % (2 * on),
          step = Math.min(span - t, (phase < on ? on : 2 * on) - phase + 1e-4);
        if (phase < on) seg(a.clone().lerp(b, t / span), a.clone().lerp(b, (t + step) / span), c, op, r);
        t += step;
        d += step;
      }
    }
  };

  // solid marks: centre + offset, so the shader can thicken them. kind 0 course, 1 reply, 2 climb and markers
  const solids = { p: [], o: [], c: [], m: [], i: [] };
  const vert = (c, o, k, ref, f, kind, r) => {
    solids.p.push(c.x, c.y, c.z);
    solids.o.push(o.x, o.y, o.z, ref);
    solids.c.push(k.r, k.g, k.b);
    solids.m.push(r, f, kind);
    return solids.p.length / 3 - 1;
  };
  const tube = (pts, fr, rad, sides, c, kind, r) => {
    const k = new THREE.Color(c),
      base = solids.p.length / 3;
    pts.forEach((p, i) => {
      const t = pts[Math.min(pts.length - 1, i + 1)]
          .clone()
          .sub(pts[Math.max(0, i - 1)])
          .normalize(),
        u = vec().crossVectors(t, UP);
      if (u.lengthSq() < 1e-6) u.set(1, 0, 0);
      u.normalize();
      const w = vec().crossVectors(u, t);
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        vert(
          p,
          u
            .clone()
            .multiplyScalar(Math.cos(a) * rad)
            .addScaledVector(w, Math.sin(a) * rad),
          k,
          rad,
          fr[i],
          kind,
          r,
        );
      }
    });
    for (let i = 1; i < pts.length; i++)
      for (let s = 0; s < sides; s++) {
        const a = base + (i - 1) * sides + s,
          b = base + (i - 1) * sides + ((s + 1) % sides);
        solids.i.push(a, b, a + sides, b, b + sides, a + sides);
      }
  };
  const solid = (geo, at, q, c, r, ref = 1) => {
    const k = new THREE.Color(c),
      g = geo.index ? geo.toNonIndexed() : geo,
      a = g.attributes.position,
      o = vec();
    for (let i = 0; i < a.count; i++) {
      o.fromBufferAttribute(a, i);
      if (q) o.applyQuaternion(q);
      solids.i.push(vert(at, o, k, ref, 0, 2, r));
    }
  };

  for (let lon = -180; lon <= 180; lon += 30)
    seg(vec(toX(lon), 0, toZ(SOUTH)), vec(toX(lon), 0, toZ(NORTH)), '#3a4566', 0.5, NEVER_FADES);
  for (let lat = -30; lat <= 60; lat += 15)
    seg(vec(toX(WEST), 0, toZ(lat)), vec(toX(EAST), 0, toZ(lat)), '#3a4566', 0.5, NEVER_FADES);
  const ring = h =>
    [
      [SOUTH, WEST],
      [SOUTH, EAST],
      [NORTH, EAST],
      [NORTH, WEST],
      [SOUTH, WEST],
    ].map(([a, b]) => vec(toX(b), h, toZ(a)));
  [-1000, 0, 1000, 1500, 1800, 1900, 1950, 2000, NOW].forEach(y =>
    poly(ring(yearToHeight(y)), '#6a78a0', y === NOW ? 0.5 : y === -1000 ? 0.6 : 0.18),
  );
  ring(0)
    .slice(0, 4)
    .forEach(p => seg(p, vec(p.x, TOP, p.z), '#6a78a0', 0.3, NEVER_FADES));

  const cities = {},
    picks = [];
  const tracks = routes.map((k, r) => {
    const h = yearToHeight(k.year),
      rt = k.path,
      c = k.colour,
      lat = k.latency,
      N = rt.points.length;
    const at = (y0, y1, rev) =>
      rt.points.map((p, i) => {
        const f = rt.along[i] / rt.length;
        return vec(toX(p[1]), y0 + (y1 - y0) * (rev ? 1 - f : f), toZ(p[0]));
      });
    const fr = rt.along.map(d => d / rt.length),
      up1 = h + climbHeight(lat),
      climb = at(h, up1),
      flat = at(h, h),
      b = climb[N - 1],
      back = at(up1, h + climbHeight(lat * 2), true);
    poly(at(0.4, 0.4), c, 0.28, r);
    poly(flat, c, 0.35, r);
    seg(flat[N - 1], b, c, 0.25, r);
    dash(back, c, 0.5, r);
    seg(flat[0], back[0], c, 0.15, r);
    [k.from, k.to].forEach(E => {
      const p = vec(toX(E.lon), 0, toZ(E.lat));
      seg(p, vec(p.x, h, p.z), c, 0.16, r);
      const q = (cities[E.name] = cities[E.name] || { p, rs: [] });
      q.rs.push(r);
    });
    tube(climb, fr, 0.8, 6, c, 2, r);
    tube(flat, fr, 0.5, 4, c, 0, r);
    tube(at(h + 2.5, h + 2.5), fr, 0.4, 4, c, 1, r);
    const dir = b
      .clone()
      .sub(climb[N - 2])
      .normalize();
    solid(new THREE.ConeGeometry(2.6, 7, 8), b, new THREE.Quaternion().setFromUnitVectors(UP, dir), c, r);
    solid(new THREE.IcosahedronGeometry(3, 1), flat[0], null, c, r);
    if (k.name === 'Intelsat I satellite')
      solid(new THREE.OctahedronGeometry(4), vec(toX(-28), h, toZ(0)), null, c, r);
    [climb, flat].forEach(l => {
      for (let i = 1; i < l.length; i++)
        picks.push(r, l[i - 1].x, l[i - 1].y, l[i - 1].z, l[i].x, l[i].y, l[i].z);
    });
    const xz = new Float32Array(N * 2);
    rt.points.forEach((p, i) => {
      xz[i * 2] = toX(p[1]);
      xz[i * 2 + 1] = toZ(p[0]);
    });
    const q = clamp(Math.log10(k.packetBits) / 9.6, 0, 1),
      mix = t => new THREE.Color(c).lerp(new THREE.Color('#fff'), t);
    return {
      k, // the route's record from routes.js
      h, // height of its year
      lat,
      interval: k.interval,
      cum: rt.along,
      len: rt.length,
      N,
      xz, // the course on the map, for moving packets without allocating
      a: flat[0],
      b: flat[N - 1],
      top: b,
      q, // packet size, 0 to 1 on a log scale
      sz: 1.5 + q * 12, // spark radius
      oc: mix(0.25 + 0.75 * q),
      bc: mix(0.1 + 0.5 * q),
      cc: new THREE.Color(c),
      alpha: 1, // fade, set by the glass
      lab: false, // whether its name shows
    };
  });
  Object.values(cities).forEach(q =>
    solid(
      new THREE.CircleGeometry(2.5, 10),
      q.p.clone().setY(0.3),
      new THREE.Quaternion().setFromAxisAngle(vec(1, 0, 0), -Math.PI / 2),
      '#8a96b8',
      NEVER_FADES,
    ),
  );

  const attr = (g, n, a, s) => g.setAttribute(n, new THREE.Float32BufferAttribute(a, s));
  const add = (o, order, parent = world) => {
    o.frustumCulled = false;
    o.renderOrder = order;
    own(o.geometry);
    own(o.material);
    parent.add(o);
    return o;
  };
  const shader = (uniformSet, source, options) =>
    new THREE.ShaderMaterial({ uniforms: uniformSet, transparent: true, ...source, ...options });
  {
    const g = new THREE.BufferGeometry();
    attr(g, 'position', lines.p, 3);
    attr(g, 'color', lines.c, 4);
    attr(g, 'track', lines.r, 1);
    add(new THREE.LineSegments(g, shader(uniforms, lineShader(ROUTE_COUNT + 1), { depthWrite: false })), 3);
  }
  {
    const g = new THREE.BufferGeometry();
    attr(g, 'position', solids.p, 3);
    attr(g, 'offset', solids.o, 4);
    attr(g, 'color', solids.c, 3);
    attr(g, 'mark', solids.m, 3);
    g.setIndex(solids.i);
    add(
      new THREE.Mesh(
        g,
        shader(uniforms, solidShader(ROUTE_COUNT + 1, ROUTE_COUNT), { side: THREE.DoubleSide }),
      ),
      4,
    );
  }

  // floor, coastlines and the glass: a second copy of the map that slides up through time
  const plane = (c, o) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry((EAST - WEST) * UNIT, (NORTH - SOUTH) * UNIT),
      new THREE.MeshBasicMaterial({
        color: c,
        transparent: true,
        opacity: o,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set((toX(WEST) + toX(EAST)) / 2, -0.5, (toZ(SOUTH) + toZ(NORTH)) / 2);
    return m;
  };
  const glassMap = new THREE.Group();
  world.add(glassMap);
  const floor = add(plane('#121a30', 0.7), 0);
  add(plane('#1a2748', 0.32), 5, glassMap);
  const coastGeometry = new THREE.BufferGeometry(),
    coastPositions = [];
  coast.forEach(l => {
    for (let i = 2; i < l.length; i += 2)
      coastPositions.push(toX(l[i - 2]), 0.2, toZ(l[i - 1]), toX(l[i]), 0.2, toZ(l[i + 1]));
  });
  attr(coastGeometry, 'position', coastPositions, 3);
  const floorCoast = add(
    new THREE.LineSegments(
      coastGeometry,
      new THREE.LineBasicMaterial({ color: '#7d8cb5', transparent: true, opacity: 0.3, depthWrite: false }),
    ),
    1,
  );
  add(
    new THREE.LineSegments(
      coastGeometry,
      new THREE.LineBasicMaterial({ color: '#a9b8e0', transparent: true, opacity: 0.75, depthWrite: false }),
    ),
    6,
    glassMap,
  );
  add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(ring(0)),
      new THREE.LineBasicMaterial({ color: '#f2c879', transparent: true, opacity: 0.7 }),
    ),
    6,
    glassMap,
  );

  // ---------- packets: one draw of camera-facing discs, core and halo together ----------
  const MAXP = ROUTE_COUNT * (MAX_PACKETS + 3),
    quad = (max, sizes) => {
      const g = new THREE.InstancedBufferGeometry();
      attr(g, 'position', [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3);
      g.setIndex([0, 1, 2, 0, 2, 3]);
      for (const n in sizes)
        g.setAttribute(
          n,
          new THREE.InstancedBufferAttribute(new Float32Array(max * sizes[n]), sizes[n]).setUsage(
            THREE.DynamicDrawUsage,
          ),
        );
      g.instanceCount = 0;
      return g;
    };
  const packetGeometry = quad(MAXP, { place: 4, tint: 4 });
  add(new THREE.Mesh(packetGeometry, shader({}, packetShader, { depthWrite: false })), 7);
  let packetCount = 0;
  const packetPos = packetGeometry.attributes.place,
    packetColour = packetGeometry.attributes.tint;
  const put = (x, y, z, r, c, a) => {
    const i = packetCount++ * 4;
    packetPos.array[i] = x;
    packetPos.array[i + 1] = y;
    packetPos.array[i + 2] = z;
    packetPos.array[i + 3] = r;
    packetColour.array[i] = c.r;
    packetColour.array[i + 1] = c.g;
    packetColour.array[i + 2] = c.b;
    packetColour.array[i + 3] = a;
  };
  const on = (s, f, dy, r, c, a) => {
    const d = f * s.len;
    let i = 1;
    while (i < s.N - 1 && s.cum[i] < d) i++;
    const c0 = s.cum[i - 1],
      t = s.cum[i] === c0 ? 0 : clamp((d - c0) / (s.cum[i] - c0), 0, 1),
      j = i * 2;
    put(
      s.xz[j - 2] + (s.xz[j] - s.xz[j - 2]) * t,
      s.h + dy,
      s.xz[j - 1] + (s.xz[j + 1] - s.xz[j - 1]) * t,
      r,
      c,
      a,
    );
  };
  const race = () => {
    packetCount = 0;
    const sim = state.sim;
    for (let r = 0; r < ROUTE_COUNT; r++) {
      const s = tracks[r],
        f = sim / s.lat;
      uniforms.sent.value[r] = Math.min(1, f);
      uniforms.returned.value[r] = clamp(f - 1, 0, 1);
      const beam = Math.min(sim, s.lat) / s.interval > MAX_PACKETS;
      uniforms.beam.value[r] = beam ? 1 : 0;
      if (s.alpha < 0.1) continue;
      const a = (0.45 + 0.55 * s.q) * s.alpha;
      if (!beam) {
        const k1 = Math.floor(sim / s.interval),
          k0 = Math.max(0, Math.ceil((sim - s.lat) / s.interval));
        for (let k = k1, j = 0; k >= k0 && j < MAX_PACKETS; k--) {
          const e = (sim - k * s.interval) / s.lat;
          if (e < 0 || e >= 1) continue;
          on(s, e, 0, s.sz, s.oc, a);
          j++;
        }
      }
      if (f >= 1 && f < 2) on(s, 2 - f, 2.5, s.sz, s.bc, (0.4 + 0.5 * s.q) * s.alpha);
      if (f >= 1) put(s.b.x, s.b.y, s.b.z, Math.max(7, s.sz * 2) / 2.4, s.cc, -0.6 * s.alpha);
      if (f >= 2) put(s.a.x, s.a.y, s.a.z, Math.max(7, s.sz * 2) / 2.4, s.cc, -0.6 * s.alpha);
    }
    packetGeometry.instanceCount = packetCount;
    packetPos.clearUpdateRanges();
    packetColour.clearUpdateRanges();
    packetPos.addUpdateRange(0, packetCount * 4);
    packetColour.addUpdateRange(0, packetCount * 4);
    packetPos.needsUpdate = packetColour.needsUpdate = true;
  };

  // ---------- labels: one texture, one draw, constant size to the eye ----------
  const labels = [],
    ATLAS_WIDTH = 2048,
    ATLAS_HEIGHT = 2048,
    atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = ATLAS_WIDTH;
  atlasCanvas.height = ATLAS_HEIGHT;
  {
    const x = atlasCanvas.getContext('2d');
    let cx = 0,
      cy = 0;
    const H = 54;
    x.textBaseline = 'middle';
    x.lineJoin = 'round';
    const put = (parts, p, size, kind, o) => {
      x.font = `500 38px Inter,system-ui,sans-serif`;
      const w = Math.ceil(parts.reduce((s, q) => s + x.measureText(q[0]).width, 0)) + 16;
      if (cx + w > ATLAS_WIDTH) {
        cx = 0;
        cy += H;
      }
      let tx = cx + 8;
      parts.forEach(([t, c]) => {
        x.strokeStyle = 'rgba(6,10,22,.92)';
        x.lineWidth = 9;
        x.strokeText(t, tx, cy + H / 2);
        x.fillStyle = c;
        x.fillText(t, tx, cy + H / 2);
        tx += x.measureText(t).width;
      });
      labels.push({
        p,
        uv: [cx / ATLAS_WIDTH, 1 - (cy + H) / ATLAS_HEIGHT, w / ATLAS_WIDTH, H / ATLAS_HEIGHT],
        w: w / H,
        size,
        kind,
        ...o,
      });
      cx += w;
    };
    tracks.forEach((s, r) =>
      put(
        [
          [s.k.name + '  ', s.k.colour],
          [formatTime(s.lat), '#b9c1d4'],
        ],
        s.top,
        0.03,
        'route',
        { r },
      ),
    );
    for (const n in cities) put([[n, '#a4aec8']], cities[n].p, 0.021, 'city', { rs: cities[n].rs });
    [
      [-1000, '1000 BCE'],
      [0, '1 CE'],
      [1000, '1000'],
      [1500, '1500'],
      [1800, '1800'],
      [1900, '1900'],
      [1950, '1950'],
      [2000, '2000'],
      [NOW, 'today'],
    ].forEach(([y, t]) =>
      put([[t, '#b9c1d4']], vec(toX(EAST), yearToHeight(y), toZ(SOUTH)), 0.024, 'tick', {}),
    );
    if (cy + H > ATLAS_HEIGHT) shell.log('Labels', 'texture is full');
  }
  const atlas = own(new THREE.CanvasTexture(atlasCanvas));
  atlas.anisotropy = 4;
  const labelGeometry = quad(labels.length, { place: 4, crop: 4, style: 3 });
  add(
    new THREE.Mesh(
      labelGeometry,
      shader({ map: { value: atlas } }, labelShader, { depthTest: false, depthWrite: false }),
    ),
    20,
  );
  const relabel = () => {
    let n = 0;
    const a = labelGeometry.attributes;
    labels.forEach(l => {
      let o = 1;
      if (l.kind === 'route') {
        const s = tracks[l.r];
        o =
          l.r === state.selected || l.r === hovered
            ? 1
            : s.lab && s.alpha > 0.1
              ? s.alpha * (state.selected >= 0 ? 0.4 : 1)
              : 0;
      } else if (l.kind === 'city')
        o = l.rs.some(r => (tracks[r].lab && tracks[r].alpha > 0.1) || r === state.selected) ? 0.9 : 0;
      if (o < 0.02) return;
      a.place.setXYZW(n, l.p.x, l.p.y, l.p.z, l.size);
      a.crop.setXYZW(n, ...l.uv);
      a.style.setXYZ(n, l.w, o, l.dy || 0);
      n++;
    });
    labelGeometry.instanceCount = n;
    for (const k of ['place', 'crop', 'style']) a[k].needsUpdate = true;
  };
  // nudge route names apart when their paths end close together from where the person stands
  const spread = () => {
    const seen = [];
    world.updateMatrixWorld();
    labels
      .filter(l => l.kind === 'route' && (tracks[l.r].lab || l.r === state.selected))
      .map(l => {
        const p = l.p.clone().applyMatrix4(world.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        return { l, x: p.x / -p.z, y: p.y / -p.z, z: p.z };
      })
      .filter(q => q.z < -0.05)
      .sort((a, b) => b.y - a.y)
      .forEach(q => {
        const y0 = q.y,
          s = q.l.size,
          w = q.l.w * s;
        for (const e of seen)
          if (q.x < e.x + e.w && e.x < q.x + w && q.y > e.y - s * 0.9 && q.y < e.y + s * 0.9)
            q.y = e.y - s * 0.9;
        seen.push({ x: q.x, y: q.y, w });
        q.l.dy = (q.y - y0) / s;
      });
    relabel();
  };
  // everything after the glass fades almost away; just below is brightest, older fades gently
  const fade = () => {
    const H = glass;
    tracks
      .filter(s => s.h <= H + 1)
      .sort((a, b) => b.h - a.h)
      .forEach((s, i) => (s.lab = i < 4));
    tracks.forEach((s, r) => {
      if (s.h > H + 1) s.lab = false;
      s.alpha = s.h > H + 1 ? 0.05 : 0.3 + 0.7 * Math.exp(-(H - s.h) / 260);
      uniforms.fade.value[r] = r === state.selected ? 1 : s.alpha;
    });
    glassMap.position.y = H;
    relabel();
  };

  // ---------- what stays with the person ----------
  {
    const p = [];
    for (let i = 0; i < 900; i++) {
      const t = Math.random() * Math.PI * 2,
        u = Math.acos(2 * Math.random() - 1),
        r = 90;
      p.push(r * Math.sin(u) * Math.cos(t), r * Math.cos(u), r * Math.sin(u) * Math.sin(t));
    }
    const g = new THREE.BufferGeometry();
    attr(g, 'position', p, 3);
    var stars = add(
      new THREE.Points(
        g,
        new THREE.PointsMaterial({
          color: '#8d9bc4',
          size: 2,
          sizeAttenuation: false,
          transparent: true,
          opacity: 0.6,
          depthWrite: false,
        }),
      ),
      -5,
      extras,
    );
  }
  const feet = add(
    new THREE.Mesh(
      new THREE.RingGeometry(0.3, 0.315, 48),
      new THREE.MeshBasicMaterial({ color: '#f2c879', transparent: true, opacity: 0.35, depthWrite: false }),
    ),
    2,
    extras,
  );
  feet.rotation.x = -Math.PI / 2;
  const dim = add(
    new THREE.Mesh(
      new THREE.SphereGeometry(50, 16, 10),
      new THREE.MeshBasicMaterial({
        color: '#05080f',
        transparent: true,
        opacity: 0.65,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      }),
    ),
    -6,
    extras,
  );

  const rays = hands.map(() => {
    const g = new THREE.Group();
    const l = add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([vec(0, 0, 0), vec(0, 0, -1)]),
        new THREE.LineBasicMaterial({ color: '#f2c879', transparent: true, opacity: 0.7, depthTest: false }),
      ),
      40,
      g,
    );
    const d = add(
      new THREE.Mesh(
        new THREE.SphereGeometry(1, 10, 8),
        new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, depthTest: false }),
      ),
      41,
      g,
    );
    const b = add(
      new THREE.Mesh(
        new THREE.CylinderGeometry(0.008, 0.014, 0.09, 10).rotateX(-Math.PI / 2).translate(0, 0, 0.05),
        new THREE.MeshBasicMaterial({ color: '#6a78a0' }),
      ),
      39,
      g,
    );
    return { g, l, d, b };
  });

  // ---------- the panel ----------
  const setYear = v => {
    state.year = clamp(v, 0, 1000);
  };
  const main = own(new Panel(1024, 966, 0.62)),
    status = own(new Panel(1024, 170, 0.62)),
    notes = own(new Panel(860, 1120, 0.5)),
    hint = own(new Panel(900, 150, 0.42));
  const thumb = add(
    new THREE.Mesh(
      new THREE.CircleGeometry(0.017, 24),
      new THREE.MeshBasicMaterial({ color: '#f2c879', depthTest: false, transparent: true }),
    ),
    33,
    main.g,
  );
  status.g.position.set(0, (main.h + status.h) / 2 + 0.004, 0);
  main.g.add(status.g);
  [main, notes, hint].forEach(p => extras.add(p.g));
  // The two panels a person can move and resize. Each is a group of parts that travel together: the panel
  // itself, whatever is attached to it, and a handle strip along the bottom. `mine` marks one the person has
  // put somewhere, which then stays there until it is out of sight and called back.
  const windows = [
    [main, [main, status]],
    [notes, [notes]],
  ].map(([p, parts]) => {
    const handle = own(new Panel(p.W, 84, p.w));
    handle.g.position.set(0, -(p.h + handle.h) / 2 - 0.004, 0);
    p.g.add(handle.g);
    handle.buttons = [
      { x: 0, y: 0, w: p.W - 230, h: 84, hold: 'move' },
      { x: p.W - 220, y: 0, w: 220, h: 84, hold: 'size' },
    ];
    return { g: p.g, handle, parts: [...parts, handle], mine: false };
  });
  const [mainWindow, notesWindow] = windows;
  const paintHandle = ({ handle }) => {
    const x = handle.clear(),
      W = handle.W;
    x.fillStyle = '#f2c879';
    x.beginPath();
    x.roundRect((W - 230) / 2 - 110, 14, 220, 10, 5);
    x.fill();
    text(x, 'Grip, or hold trigger here, to move', (W - 230) / 2, 62, 28, '#ece6da', 'center');
    x.fillStyle = 'rgba(255,255,255,.2)';
    x.fillRect(W - 225, 16, 2, 52);
    text(x, 'Resize', W - 195, 52, 28, '#ece6da');
    x.strokeStyle = '#f2c879';
    x.lineWidth = 5;
    x.beginPath();
    x.moveTo(W - 62, 60);
    x.lineTo(W - 32, 60);
    x.lineTo(W - 32, 30);
    x.moveTo(W - 34, 58);
    x.lineTo(W - 70, 22);
    x.stroke();
    handle.done();
  };
  windows.forEach(paintHandle);
  const SLIDER_X = 60,
    SLIDER_WIDTH = 904,
    bar = {
      x: SLIDER_X - 30,
      y: 16,
      w: SLIDER_WIDTH + 60,
      h: 96,
      drag: x => setYear(((x - SLIDER_X) / SLIDER_WIDTH) * 1000),
    };
  const row = (y, h, items) => {
    const W = 964,
      gap = 16,
      tot = items.reduce((s, i) => s + (i.f || 1), 0),
      u = (W - gap * (items.length - 1)) / tot;
    let x = 30;
    return items.map(i => {
      const w = u * (i.f || 1),
        b = { x, y, w, h, ...i };
      x += w + gap;
      return b;
    });
  };
  const paintMain = () => {
    const x = main.clear(),
      ar = mode === 'ar';
    x.fillStyle = 'rgba(255,255,255,.16)';
    x.beginPath();
    x.roundRect(SLIDER_X, 56, SLIDER_WIDTH, 10, 5);
    x.fill();
    [
      [-1000, '1000 BCE'],
      [1000, '1000'],
      [1500, '1500'],
      [1800, '1800'],
      [1900, '1900'],
      [2000, '2000'],
      [NOW, 'today'],
    ].forEach(([y, t]) => {
      const X = SLIDER_X + (SLIDER_WIDTH * yearToHeight(y)) / TOP;
      x.fillStyle = 'rgba(255,255,255,.4)';
      x.fillRect(X - 1, 52, 2, 18);
      text(
        x,
        t,
        X,
        102,
        24,
        '#9aa3b8',
        y < 0 ? 'left' : y === NOW ? 'right' : 'center',
        y < 0 ? -20 : y === NOW ? 20 : 0,
      );
    });
    main.buttons = [
      bar,
      ...row(136, 90, [
        { label: 'Slider moves', size: 30, f: 0.9, plain: 1 },
        { label: 'The map', accent: !state.flow, fn: () => setFlow(false) },
        { label: 'Time', accent: state.flow, fn: () => setFlow(true) },
      ]),
      ...row(242, 90, [
        { label: '−', size: 52, fn: () => (state.rate = Math.max(0, state.rate - 1)) },
        { label: TIME_SCALES[state.rate][1], sub: 'Time scale', f: 4.2, flat: 1 },
        { label: '+', size: 52, fn: () => (state.rate = Math.min(13, state.rate + 1)) },
      ]),
      ...row(348, 90, [
        { label: state.playing ? 'Pause' : 'Play', fn: () => (state.playing = !state.playing) },
        {
          label: 'Send again',
          fn: () => {
            state.sim = 0;
            state.playing = true;
          },
        },
        {
          label: 'How to read',
          fn: () => {
            state.selected = -1;
            openNotes();
            fade();
          },
        },
      ]),
      ...row(
        454,
        90,
        ar
          ? [
              { label: 'Place again', fn: () => startPlacing() },
              { label: 'Level', fn: level },
              { label: state.dim ? 'Show room' : 'Dim room', fn: () => (state.dim = !state.dim) },
            ]
          : [
              {
                label: state.inside ? 'Step back' : 'Step inside',
                fn: () => {
                  state.inside = !state.inside;
                  stand();
                },
              },
              {
                label: state.ride ? 'Ride glass: on' : 'Ride glass: off',
                fn: () => {
                  state.ride = !state.ride;
                  state.inside = true;
                  stand();
                },
              },
              {
                label: 'Reset view',
                fn: () => {
                  state.inside = true;
                  state.ride = false;
                  stand();
                },
              },
            ],
      ),
      ...row(560, 90, [
        { label: shell.reloading ? 'Loading…' : 'Reload world', accent: 1, fn: () => shell.reload() },
        { label: 'Leave', fn: () => shell.leave() },
      ]),
    ];
    main.drawButtons();
    const g = x.createLinearGradient(290, 0, 450, 0);
    ['#6f7f9e', '#b8b3a0', '#e8b54a', '#ffd64a'].forEach((c, i) => g.addColorStop(i / 3, c));
    x.fillStyle = g;
    x.fillRect(290, 680, 160, 16);
    x.fillStyle = CLOSED;
    x.fillRect(790, 680, 24, 16);
    text(x, 'Cost of one message', 30, 698, 24, '#9aa3b8');
    text(x, 'anyone to only the rich', 466, 698, 24, '#9aa3b8');
    text(x, 'closed', 826, 698, 24, '#9aa3b8');
    const help = ar
      ? [
          'Point at a path and pull the trigger for its numbers.',
          'Grip to pick the map up, turn or tip it. Both grips to resize.',
          'Pointing at a panel, the grips move and resize the panel instead.',
          'Right stick up and down: time. A or X: hide a panel, or bring it back.',
        ]
      : [
          'Point at a path and pull the trigger for its numbers.',
          'Left stick: move. Right stick: time, and turn. Grip: drag the world.',
          'Both grips: resize. Pointing at a panel, the grips work on it instead.',
          'A or X: hide this panel, or bring back a lost one.',
        ];
    help.forEach((t, i) => text(x, t, 30, 740 + i * 33, 26, '#ece6da'));
    let y = 878;
    if (shell.note) {
      text(x, shell.note, 30, y, 26, '#f2c879');
      y += 34;
    }
    const es = shell.errors.slice(-2);
    if (!es.length) text(x, 'No errors', 30, y, 24, '#7fae9a');
    es.forEach(e =>
      wrap(x, `${e.text}${e.n > 1 ? ` (${e.n} times)` : ''}`, 960, 24)
        .slice(0, 2)
        .forEach(l => {
          if (y < 956) {
            text(x, l, 30, y, 24, '#ff8f73');
            y += 30;
          }
        }),
    );
    main.done();
  };
  let statusKey = '';
  const paintStatus = () => {
    const y = heightToYear(glass),
      yr = glass >= TOP * 0.999 ? 'today' : y < 0 ? `${-y} BCE` : y === 0 ? '1 CE' : `${y}`,
      now = glass >= TOP * 0.999 ? NOW : y,
      n = routes.filter(k => now >= k.inUse[0] && now <= k.inUse[1]).length,
      s = shell.stats;
    const a = [
        yr,
        `${n ? n : 'No'} link${n === 1 ? '' : 's'} in use`,
        `${formatElapsed(state.sim)} elapsed`,
        `Version ${VERSION}`,
        `${s.fps} frames a second, slowest ${s.worst} ms`,
      ],
      k = a.join();
    if (k === statusKey) return;
    statusKey = k;
    const x = status.clear();
    text(x, 'Map at', 30, 44, 24, '#9aa3b8');
    text(x, a[0], 30, 102, 58, '#f2c879', undefined, 0, '500');
    text(x, a[1], 994, 56, 30, '#ece6da', 'right');
    text(x, a[2], 994, 98, 30, '#ece6da', 'right');
    text(x, a[3], 30, 150, 24, '#9aa3b8');
    text(x, a[4], 994, 150, 24, s.fps && s.fps < 65 && mode !== 'page' ? '#ff8f73' : '#9aa3b8', 'right');
    status.done();
  };
  const paintNotes = () => {
    const x = notes.clear();
    let y = 0;
    const par = (t, size, c, gap = 14) => {
      wrap(x, t, 790, size).forEach(l => {
        y += size * 1.34;
        text(x, l, 35, y, size, c);
      });
      y += gap;
    };
    notes.buttons = [
      {
        x: 750,
        y: 16,
        w: 94,
        h: 84,
        label: '×',
        size: 52,
        fn: () => {
          state.notes = false;
          state.selected = -1;
          fade();
        },
      },
    ];
    if (state.selected < 0) {
      text(
        x,
        'How to read it',
        35,
        78,
        54,
        '#ece6da',
        'left',
        0,
        '600',
        '"Cormorant Garamond",Georgia,serif',
      );
      y = 110;
      par(
        'Each message is a path. It leaves its origin and climbs while it travels, so the slope is the speed: a rider climbs steeply, a ship leans, a telegraph lies almost flat. The dashed line climbing back is the reply.',
        28,
        '#ece6da',
      );
      par(
        `History rises upward, stretched so recent centuries get room. ${state.flow ? 'The map stays still and time slides through it as you move the slider.' : 'A copy of the map, the glass, slides up through time.'} What comes after it fades almost away and what is just before it shines brightest.`,
        28,
        '#ece6da',
      );
      par(
        'Every route starts at once, and sparks cross at their true speed under the time scale. Spark size is packet size: how much one trip carries. Sparks leave as often as the real service did. More than two dozen in flight shows as a solid beam.',
        28,
        '#ece6da',
      );
      par(
        'Each climb uses a two-thirds-power clock, so a month climbs about ten times as high as a day. A letter counts as about 2,000 characters. Many figures are reasoned estimates: each route says which ones have a source. Read the rest to the nearest power of ten.',
        25,
        '#9aa3b8',
      );
    } else {
      const k = routes[state.selected],
        serif = '"Cormorant Garamond",Georgia,serif';
      x.font = `600 54px ${serif}`;
      const size = Math.min(54, (54 * 700) / x.measureText(k.name).width);
      text(x, k.name, 35, 78, size, k.colour, 'left', 0, '600', serif);
      y = 92;
      par(`${formatYear(k.year)}. ${k.from.name} to ${k.to.name}. ${k.medium}.`, 27, '#f2c879', 4);
      par(
        `In use roughly ${formatYear(k.inUse[0])} to ${k.inUse[1] >= NOW ? 'today' : formatYear(k.inUse[1])}`,
        24,
        '#9aa3b8',
        12,
      );
      const cell = (c, r, l, v, w = 388) => {
        const X = 35 + c * 402,
          Y0 = y + r * 96;
        x.fillStyle = 'rgba(255,255,255,.06)';
        x.beginPath();
        x.roundRect(X, Y0, w, 86, 10);
        x.fill();
        text(x, l, X + 16, Y0 + 30, 21, '#9aa3b8');
        x.font = '500 30px Inter';
        text(
          x,
          v,
          X + 16,
          Y0 + 68,
          Math.min(30, (30 * (w - 30)) / x.measureText(v).width),
          '#ece6da',
          'left',
          0,
          '500',
        );
      };
      cell(0, 0, 'Latency, one way', formatTime(k.latency));
      cell(1, 0, 'Round trip', formatTime(k.latency * 2));
      cell(0, 1, 'Packet, one trip', formatPacket(k.packetBits));
      cell(1, 1, 'Departs', formatInterval(k.interval));
      cell(0, 2, 'Bandwidth, packet ÷ interval', formatBandwidth(k.bandwidth));
      cell(1, 2, 'Effective speed', formatSpeed(k.km / (k.latency / 3600)));
      cell(0, 3, k.realKm ? 'Distance' : 'Distance as drawn', `${Math.round(k.km).toLocaleString('en')} km`);
      cell(1, 3, 'Cost to send one message', formatCost(k.wageHours));
      y += 392;
      par(k.costNote + '.', 25, k.colour, 10);
      par(k.note, 26, '#ece6da', 10);
      par(`Packet: ${k.packet}. Departures: ${k.departs}.`, 22, '#9aa3b8', 10);
      par(
        k.sourced
          ? `Sources cover ${k.sourced}. Other figures are estimates.`
          : 'No source yet: every figure here is an estimate.',
        22,
        k.sourced ? '#7fae9a' : '#e8b54a',
      );
      if (y > 1120) shell.log('Notes', `${k.name} runs past the panel`);
    }
    notes.drawButtons();
    notes.done();
  };
  const refresh = () => {
    if (disposed) return;
    paintMain();
    if (state.notes) paintNotes();
    sync();
  };
  const sync = () => {
    const xr = mode !== 'page',
      pl = mode === 'ar' && !state.placed;
    main.g.visible = xr && state.panel && !pl;
    notes.g.visible = xr && state.notes && !pl;
    hint.g.visible = pl;
    stars.visible = mode !== 'ar';
    feet.visible = mode === 'vr';
    dim.visible = mode === 'ar' && state.dim;
    rays.forEach(r => (r.g.visible = xr));
    floor.visible = floorCoast.visible = !state.flow || pl; // one map only when it is the fixed one
    floor.material.opacity = mode === 'ar' ? 0.88 : 0.7;
    uniforms.boost.value = mode === 'ar' ? 1.5 : 1;
  };
  {
    const x = hint.clear();
    text(x, 'Point where the map should stand, then pull the trigger.', 450, 62, 30, '#ece6da', 'center');
    text(x, 'Stick up and down moves it nearer or farther.', 450, 112, 26, '#9aa3b8', 'center');
    hint.done();
  }

  // ---------- placing things around the person ----------
  const head = vec(),
    headTurn = new THREE.Quaternion(),
    yaw = new THREE.Quaternion(),
    t1 = vec(),
    t2 = vec(),
    q1 = new THREE.Quaternion();
  const readHead = () => {
    camera.matrixWorld.decompose(head, headTurn, t1);
    t1.set(0, 0, -1).applyQuaternion(headTurn);
    if (Math.hypot(t1.x, t1.z) > 0.05) yaw.setFromAxisAngle(UP, Math.atan2(-t1.x, -t1.z));
  };
  const seat = (g, x, y, z) => {
    g.position.set(x, y, z).applyQuaternion(yaw).add(head);
    g.lookAt(head);
  };
  // back to the usual spot in front of the person, at the usual size
  const reseat = w => {
    readHead();
    if (w === mainWindow) seat(w.g, -0.46, -0.3, -0.74);
    else seat(w.g, 0.46, -0.12, -0.76);
    w.g.scale.setScalar(1);
    w.mine = false;
    sharpen(w);
  };
  // out of sight: off to the side, behind, far away, or seen from its blank back
  const lost = w => {
    readHead();
    t1.copy(w.g.position).sub(head);
    const far = t1.length();
    t1.normalize();
    return (
      far > 5 ||
      t1.dot(t2.set(0, 0, -1).applyQuaternion(headTurn)) < 0.64 ||
      t1.dot(t2.set(0, 0, 1).applyQuaternion(w.g.quaternion)) > -0.2
    );
  };
  const recall = w => {
    if (!w.mine || lost(w)) reseat(w);
  };
  const showPanel = () => {
    windows.forEach(recall);
    state.panel = true;
    sync();
  };
  const openNotes = () => {
    if (!state.notes) recall(notesWindow);
    state.notes = true;
  };
  // redraw the text with as many pixels as the panel's apparent size needs, so it is never blurred or shimmering
  const apparent = w => (w.g.scale.x * PANEL_DISTANCE) / Math.max(0.2, w.g.position.distanceTo(head));
  const sharpen = w => {
    const k = clamp(Math.round(apparent(w) * 4) / 4, 0.5, 2);
    if (!w.parts.filter(p => p.setDensity(k)).length) return;
    paintHandle(w);
    if (w === mainWindow) {
      statusKey = '';
      paintStatus();
    }
    refresh();
  };
  // Time moves through a fixed map by sliding the whole cube along its own upright as the glass climbs it.
  // `lift` is what is left of the glide when switching between the two, in scene units.
  let lift = 0;
  const carried = () => state.flow || (mode === 'vr' && state.inside && state.ride);
  const slide = units => {
    world.position.add(t1.set(0, units * world.scale.x, 0).applyQuaternion(world.quaternion));
    if (grab) grab.wp.add(t1.set(0, units * grab.ws, 0).applyQuaternion(grab.wq));
  };
  // where the glass stands when it is the fixed map: at the top of the cube's own space, so that history hangs
  // below it and rises through it, but in VR no higher than a table
  const fixedHeight = s => (state.inside && state.ride ? 0.95 : Math.min(0.95, 0.03 + TOP * s));
  const setFlow = on => {
    if (state.flow === on) return;
    const was = carried();
    state.flow = on;
    if (mode === 'ar') lift += on ? TOP - glass : glass - TOP;
    else if (was !== carried()) {
      const s = world.scale.x;
      lift = ((on ? fixedHeight(s) - glass * s : 0.03) - world.position.y) / s;
    }
  };
  const stand = () => {
    readHead();
    lift = 0;
    world.quaternion.copy(yaw);
    const s = state.inside ? SCALE_INSIDE : SCALE_OVERVIEW;
    world.scale.setScalar(s);
    // inside: the map is at the person's feet, just ahead, and history towers over it. Riding: the glass is a
    // table round the person at the chosen year, and moving through time lifts them like an elevator
    const o = state.inside
      ? t1.set(-toX(0) * s, 0, state.ride ? -toZ(-28) * s : -toZ(SOUTH) * s - 0.7)
      : t1.set((-(toX(WEST) + toX(EAST)) / 2) * s, 0, -toZ(SOUTH) * s - 2.4);
    o.applyQuaternion(yaw);
    world.position.set(head.x + o.x, carried() ? fixedHeight(s) - glass * s : 0.03, head.z + o.z);
  };
  const level = () => {
    t1.set(0, 0, 1).applyQuaternion(world.quaternion);
    world.quaternion.setFromAxisAngle(UP, Math.atan2(t1.x, t1.z));
  };
  let reach = 0.8,
    hitSrc = null,
    hitFor = null,
    hitPose = null;
  const dropHit = () => {
    try {
      hitSrc && hitSrc.cancel();
    } catch {}
    hitSrc = hitFor = hitPose = null;
  };
  const startPlacing = () => {
    state.placed = false;
    lift = 0;
    hold = null;
    reach = 0.8;
    world.scale.setScalar(SCALE_TABLETOP);
    sync();
  };
  const pointer = () =>
    hands.find(h => h.userData.src && h.userData.src.handedness === 'right') ||
    hands.find(h => h.userData.src);
  const placing = frame => {
    const h = pointer();
    readHead();
    if (!h) {
      world.visible = false;
      seat(hint.g, 0, -0.1, -0.9);
      return;
    }
    world.visible = true;
    const s = shell.session;
    // use a real surface where the headset knows one, otherwise a point along the ray, stopping at the floor
    if (hitFor !== h.userData.src) {
      dropHit();
      hitFor = h.userData.src;
      if (s && s.requestHitTestSource)
        s.requestHitTestSource({ space: hitFor.targetRaySpace })
          .then(x => {
            if (state.placed || disposed || hitFor !== h.userData.src) x.cancel();
            else hitSrc = x;
          })
          .catch(() => {});
    }
    hitPose = null;
    if (hitSrc && frame) {
      const res = frame.getHitTestResults(hitSrc),
        p = res.length && res[0].getPose(shell.renderer.xr.getReferenceSpace());
      if (p) {
        q1.copy(p.transform.orientation);
        if (t1.set(0, 1, 0).applyQuaternion(q1).y > 0.7) hitPose = p.transform.position;
      }
    }
    h.getWorldPosition(t1);
    t2.set(0, 0, -1).applyQuaternion(h.getWorldQuaternion(q1));
    let d = reach;
    if (t2.y < 0) d = Math.min(d, t1.y / -t2.y);
    if (hitPose) t1.copy(hitPose);
    else t1.addScaledVector(t2, Math.max(0.15, d));
    t2.set(head.x - t1.x, 0, head.z - t1.z);
    world.quaternion.setFromAxisAngle(UP, Math.atan2(t2.x, t2.z));
    const w = world.scale.x;
    t2.set(((toX(WEST) + toX(EAST)) / 2) * w, 0, ((toZ(SOUTH) + toZ(NORTH)) / 2) * w).applyQuaternion(
      world.quaternion,
    );
    world.position.copy(t1).sub(t2);
    hint.g.position.copy(t1).setY(t1.y + TOP * w + 0.09);
    hint.g.lookAt(head);
  };

  // ---------- controllers ----------
  const ray = new THREE.Raycaster();
  const target = [null, null],
    drag = [null, null],
    grip = [false, false],
    btn = [{}, {}];
  let grab = null,
    hold = null; // the panel being moved or resized, and the hands doing it
  const im = new THREE.Matrix4(),
    lo = vec(),
    ld = vec();
  const openWindows = () => windows.filter(w => w.g.visible);
  // nearest path to the ray by angle, so thin lines are easy to hit
  const pick = () => {
    im.copy(world.matrixWorld).invert();
    lo.copy(ray.ray.origin).applyMatrix4(im);
    ld.copy(ray.ray.direction).transformDirection(im);
    let best = 0.022,
      br = -1,
      bd = 0;
    for (let i = 0; i < picks.length; i += 7) {
      const r = picks[i];
      if (tracks[r].alpha < 0.1 && r !== state.selected) continue;
      const ax = picks[i + 1],
        ay = picks[i + 2],
        az = picks[i + 3],
        ux = picks[i + 4] - ax,
        uy = picks[i + 5] - ay,
        uz = picks[i + 6] - az,
        wx = ax - lo.x,
        wy = ay - lo.y,
        wz = az - lo.z;
      const a = ux * ux + uy * uy + uz * uz,
        b = ux * ld.x + uy * ld.y + uz * ld.z,
        d = ux * wx + uy * wy + uz * wz,
        e = ld.x * wx + ld.y * wy + ld.z * wz,
        D = a - b * b;
      let s = D > 1e-9 ? clamp((b * e - d) / D, 0, 1) : 0;
      const t = b * s + e;
      if (t <= 0) continue;
      const dx = wx + ux * s - ld.x * t,
        dy = wy + uy * s - ld.y * t,
        deadZone = wz + uz * s - ld.z * t,
        ang = Math.sqrt(dx * dx + dy * dy + deadZone * deadZone) / t;
      if (ang < best) {
        best = ang;
        br = r;
        bd = t * world.scale.x;
      }
    }
    return br < 0 ? null : { r: br, d: bd };
  };
  const aim = i => {
    const h = hands[i],
      v = rays[i];
    target[i] = null;
    v.g.visible = !!h.userData.src && mode !== 'page';
    if (!v.g.visible) return;
    h.matrixWorld.decompose(v.g.position, v.g.quaternion, t1);
    ray.ray.origin.copy(v.g.position);
    ray.ray.direction.set(0, 0, -1).applyQuaternion(v.g.quaternion);
    let d = 0;
    for (const w of openWindows())
      for (const p of w.parts) {
        if (drag[i] && drag[i].p !== p) continue;
        const x = p.hit(ray, !!drag[i]);
        if (x && (!d || x.d < d)) {
          target[i] = { w, p, ...x };
          d = x.d;
        }
      }
    if (!d && !drag[i] && !grab && !hold && !(mode === 'ar' && !state.placed)) {
      const x = pick();
      if (x) {
        target[i] = x;
        d = x.d;
      }
    }
    v.l.scale.z = d || (mode === 'ar' && !state.placed ? reach : 1.5);
    v.l.material.opacity = d ? 0.8 : 0.3;
    v.d.visible = !!d;
    v.d.position.z = -d;
    v.d.scale.setScalar(d * 0.006);
  };
  const buzz = (i, s = 0.4, ms = 15) => {
    const g = hands[i].userData.src && hands[i].userData.src.gamepad,
      a = g && g.hapticActuators && g.hapticActuators[0];
    if (a && a.pulse) a.pulse(s, ms);
  };
  const press = i => {
    if (mode === 'page') return;
    if (mode === 'ar' && !state.placed) {
      if (!world.visible) return;
      state.placed = true;
      lift = state.flow ? TOP - glass : 0;
      dropHit();
      buzz(i, 0.7, 30);
      showPanel();
      refresh();
      return;
    }
    const t = target[i];
    if (!t) return;
    buzz(i);
    if (t.p) {
      if (t.b && t.b.hold) take(i, 'trigger', t, t.b.hold);
      else if (hold) return;
      else if (t.b && t.b.drag) {
        drag[i] = { p: t.p, b: t.b };
        t.b.drag(t.x);
      } else if (t.b && t.b.fn) {
        t.b.fn();
        refresh();
      }
    } else {
      state.selected = t.r;
      openNotes();
      fade();
      refresh();
    }
  };

  // ---------- moving and resizing a panel ----------
  // One hand carries it on the end of the ray, and it keeps turning to face the person. A second hand makes
  // that a stretch, the same as for the world. The corner of the handle strip resizes with one hand.
  const handRay = i => {
    hands[i].getWorldPosition(ray.ray.origin);
    ray.ray.direction.set(0, 0, -1).applyQuaternion(hands[i].getWorldQuaternion(q1));
    return ray.ray;
  };
  // small enough to read and no smaller, large enough to fill the view and no larger
  const sizeLimits = (w, now) => {
    const r = w.g.position.distanceTo(head) / PANEL_DISTANCE;
    return [Math.min(now, Math.max(0.25, 0.55 * r)), Math.max(now, Math.min(4, 2.5 * r))];
  };
  // note where everything is now, so that the next movement carries on from here without a jump
  const rebase = (kind, d) => {
    const { w, by } = hold,
      g = w.g;
    readHead();
    hold.scale = g.scale.x;
    hold.limits = sizeLimits(w, g.scale.x);
    if (by.length > 1) {
      hold.kind = 'stretch';
      const [a, b] = by.map(x => hands[x.i].getWorldPosition(vec()));
      hold.span = Math.max(0.08, a.distanceTo(b));
      hold.middle = a.add(b).multiplyScalar(0.5);
      hold.from = g.position.clone();
      return;
    }
    hold.kind = kind;
    const r = handRay(by[0].i);
    hold.d = d || clamp(r.origin.distanceTo(g.position), 0.15, 4);
    if (kind === 'size') {
      hold.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        vec(0, 0, 1).applyQuaternion(g.quaternion),
        g.position,
      );
      hold.radius = Math.max(0.05, r.at(hold.d, vec()).distanceTo(g.position));
    } else
      hold.offset = r
        .at(hold.d, vec())
        .sub(g.position)
        .applyQuaternion(g.quaternion.clone().invert())
        .divideScalar(g.scale.x);
  };
  const take = (i, button, t, kind) => {
    if (hold) {
      if (hold.by.some(x => x.i === i)) return;
      hold.by.push({ i, button });
      rebase();
    } else {
      if (grab) return;
      drag[i] = null;
      hold = { w: t.w, by: [{ i, button }] };
      rebase(kind, t.d);
    }
    buzz(i, 0.5, 20);
  };
  // true if this button was one of those holding a panel
  const release = (i, button) => {
    if (!hold || !hold.by.some(x => x.i === i && (!button || x.button === button))) return false;
    hold.by = hold.by.filter(x => x.i !== i);
    if (hold.by.length) rebase('move');
    else {
      const w = hold.w;
      hold = null;
      sharpen(w);
    }
    return true;
  };
  const moveHold = dt => {
    const { w, by, kind, limits } = hold,
      g = w.g;
    w.mine = true;
    readHead();
    if (kind === 'stretch') {
      const a = hands[by[0].i].getWorldPosition(vec()),
        b = hands[by[1].i].getWorldPosition(vec());
      g.scale.setScalar(clamp((hold.scale * a.distanceTo(b)) / hold.span, ...limits));
      g.position.copy(a.add(b).multiplyScalar(0.5)).sub(hold.middle).add(hold.from);
    } else {
      const r = handRay(by[0].i);
      if (kind === 'size') {
        if (r.intersectPlane(hold.plane, t1))
          g.scale.setScalar(clamp((hold.scale * t1.distanceTo(g.position)) / hold.radius, ...limits));
        return;
      }
      r.at(hold.d, t1);
      g.position.copy(t2.copy(hold.offset).multiplyScalar(g.scale.x).applyQuaternion(g.quaternion).negate());
      g.position.add(t1);
    }
    g.position.y = Math.max(0.1, g.position.y);
    // turn to the person, except from straight above or below, where there is no right way up
    if (Math.hypot(g.position.x - head.x, g.position.z - head.z) < 0.12) return;
    q1.copy(g.quaternion);
    g.lookAt(head);
    q1.slerp(g.quaternion, 1 - Math.exp(-dt * 10));
    g.quaternion.copy(q1);
  };
  // the stick pushes a carried panel away or draws it in, growing it with distance so the text looks the same size
  const pushHold = (y, dt) => {
    if (hold.kind !== 'move' || !y) return;
    const g = hold.w.g,
      was = g.position.distanceTo(head);
    hold.d = clamp(hold.d * Math.exp(-y * dt * 1.4), 0.3, 4);
    moveHold(0);
    g.scale.setScalar(clamp((g.scale.x * g.position.distanceTo(head)) / Math.max(0.05, was), 0.25, 4));
  };

  const regrab = () => {
    const g = hands.filter((h, i) => grip[i] && h.userData.src);
    grab =
      hold || !g.length || (mode === 'ar' && !state.placed)
        ? null
        : {
            g,
            p: g.map(h => h.getWorldPosition(vec())),
            q: g[0].getWorldQuaternion(new THREE.Quaternion()),
            wp: world.position.clone(),
            wq: world.quaternion.clone(),
            ws: world.scale.x,
          };
  };
  const flat = v => {
    if (mode === 'vr') v.y = 0;
    return v;
  };
  const moveGrab = () => {
    const g = grab,
      a = g.g[0].getWorldPosition(t1);
    if (g.g.length === 1) {
      if (mode === 'vr') {
        world.position.copy(g.wp).add(a).sub(g.p[0]);
        return;
      }
      q1.copy(g.g[0].getWorldQuaternion(new THREE.Quaternion())).multiply(g.q.clone().invert());
      world.position.copy(g.wp).sub(g.p[0]).applyQuaternion(q1).add(a);
      world.quaternion.copy(q1).multiply(g.wq);
      return;
    }
    const b = g.g[1].getWorldPosition(t2),
      v0 = g.p[1].clone().sub(g.p[0]),
      v1 = b.clone().sub(a),
      lim = mode === 'ar' ? [0.0001, 0.0025] : [0.0006, 0.03];
    const s = clamp((g.ws * v1.length()) / Math.max(0.02, v0.length()), ...lim),
      m0 = g.p[0].clone().add(g.p[1]).multiplyScalar(0.5),
      m1 = a.clone().add(b).multiplyScalar(0.5);
    // in VR the world only turns about the vertical, so the horizon never tips
    if (flat(v0).lengthSq() > 1e-4 && flat(v1).lengthSq() > 1e-4)
      q1.setFromUnitVectors(v0.normalize(), v1.normalize());
    else q1.identity();
    world.scale.setScalar(s);
    world.quaternion.copy(q1).multiply(g.wq);
    world.position
      .copy(g.wp)
      .sub(m0)
      .multiplyScalar(s / g.ws)
      .applyQuaternion(q1)
      .add(m1);
  };
  const about = a => {
    readHead();
    q1.setFromAxisAngle(UP, a);
    world.position.sub(head).applyQuaternion(q1).add(head);
    world.quaternion.premultiply(q1);
  };
  const deadZone = v => (Math.abs(v) < 0.18 ? 0 : (v - Math.sign(v) * 0.18) / 0.82);
  const sticks = dt => {
    hands.forEach((h, i) => {
      const s = h.userData.src,
        g = s && s.gamepad;
      if (!g) return;
      const ax = g.axes.length > 2 ? [g.axes[2], g.axes[3]] : [g.axes[0] || 0, g.axes[1] || 0],
        x = deadZone(ax[0]),
        y = deadZone(ax[1]),
        b = btn[i],
        down = n => !!(g.buttons[n] && g.buttons[n].pressed);
      if (down(4) && !b.a && !hold) {
        if (state.panel && main.g.visible && !lost(mainWindow)) state.panel = false;
        else showPanel();
        refresh();
      }
      if (down(5) && !b.b) {
        state.playing = !state.playing;
        refresh();
      }
      b.a = down(4);
      b.b = down(5);
      if (mode === 'ar' && !state.placed) {
        if (h === pointer()) reach = clamp(reach - y * dt * 1.2, 0.25, 4);
        return;
      }
      if (hold && hold.by.some(x => x.i === i)) {
        pushHold(y, dt);
        return;
      }
      if (s.handedness === 'left' && mode === 'vr') {
        if (x || y) {
          readHead();
          world.position.sub(
            t1
              .set(x, 0, y)
              .applyQuaternion(yaw)
              .multiplyScalar(dt * 1.6),
          );
        }
        return;
      }
      if (s.handedness === 'left') {
        if (x) {
          const w = world.scale.x;
          t2.set(((toX(WEST) + toX(EAST)) / 2) * w, 0, ((toZ(SOUTH) + toZ(NORTH)) / 2) * w)
            .applyQuaternion(world.quaternion)
            .add(world.position);
          q1.setFromAxisAngle(UP, -x * dt * 1.4);
          world.position.sub(t2).applyQuaternion(q1).add(t2);
          world.quaternion.premultiply(q1);
        }
        return;
      }
      if (y) setYear(state.year - y * dt * 220);
      if (mode === 'vr') {
        if (Math.abs(x) > 0.6 && !b.t) {
          b.t = 1;
          about((Math.sign(x) * Math.PI) / 6);
        }
        if (Math.abs(x) < 0.3) b.t = 0;
      }
    });
  };
  const listeners = hands.map((h, i) => ({
    selectstart: () => press(i),
    selectend: () => {
      release(i, 'trigger');
      if (drag[i]) {
        drag[i] = null;
        refresh();
      }
    },
    squeezestart: () => {
      grip[i] = true;
      const t = target[i];
      if (hold || (!grab && t && t.w && t.w.g.visible)) take(i, 'grip', t, 'move');
      else regrab();
    },
    squeezeend: () => {
      grip[i] = false;
      if (!release(i, 'grip')) regrab();
    },
    disconnected: () => {
      grip[i] = false;
      drag[i] = null;
      if (!release(i)) regrab();
    },
  }));

  // ---------- the page behind the buttons, before a session starts ----------
  let settle = 0,
    clock = 0;
  const page = t => {
    const s = 0.0021,
      wide = camera.aspect > 1.1;
    world.visible = true;
    world.scale.setScalar(s);
    world.quaternion.setFromAxisAngle(UP, Math.sin(t / 9000) * 0.35);
    t1.set(
      ((toX(WEST) + toX(EAST)) / 2) * s,
      (TOP / 2) * s,
      ((toZ(SOUTH) + toZ(NORTH)) / 2) * s,
    ).applyQuaternion(world.quaternion);
    world.position.set(wide ? 1.6 : 0, 0, -5).sub(t1);
    camera.position.set(0, 0.5, 0);
    camera.quaternion.identity();
    camera.rotation.x = -0.1;
  };

  const api = {
    VERSION,
    setMode(m) {
      mode = m;
      dropHit();
      lift = 0;
      grab = hold = null;
      grip.fill(false);
      drag.fill(null);
      world.visible = m === 'page';
      scene.background = m === 'ar' ? null : new THREE.Color('#0a0f1e');
      settle = m === 'page' ? 0 : 4;
      if (m !== 'page') {
        state.placed = false;
        state.panel = true;
        state.pose = null;
        windows.forEach(w => (w.mine = false));
      }
      refresh();
    },
    attach() {
      scene.add(world, extras);
      hands.forEach((h, i) => {
        for (const n in listeners[i]) h.addEventListener(n, listeners[i][n]);
      });
      if (mode !== shell.mode) {
        const keep = state.pose;
        api.setMode(shell.mode);
        if (keep) {
          state.placed = keep.placed;
          state.panel = keep.panel;
          world.position.fromArray(keep.p);
          world.quaternion.fromArray(keep.q);
          world.scale.setScalar(keep.s);
          readHead();
          windows.forEach((w, i) => {
            const ui = keep.ui[i];
            w.g.position.fromArray(ui.p);
            w.g.quaternion.fromArray(ui.q);
            w.g.scale.setScalar(ui.s || 1); // versions before 0.3.0 had one size
            w.mine = !!ui.mine;
            sharpen(w);
          });
          settle = 0;
          world.visible = true;
        }
      }
      fade();
      refresh();
    },
    detach() {
      scene.remove(world, extras);
      hands.forEach((h, i) => {
        for (const n in listeners[i]) h.removeEventListener(n, listeners[i][n]);
      });
      dropHit();
    },
    dispose() {
      disposed = true;
      disposables.forEach(o => o.dispose());
    },
    getState() {
      // finish any glide still under way, since the next version starts with the glass at its year
      if (mode !== 'page' && !settle) {
        slide(lift - (carried() ? (TOP * state.year) / 1000 - glass : 0));
        lift = 0;
        glass = (TOP * state.year) / 1000;
        fade();
      }
      return {
        ...state,
        pose:
          mode === 'page' || settle
            ? null
            : {
                placed: state.placed,
                panel: state.panel,
                p: world.position.toArray(),
                q: world.quaternion.toArray(),
                s: world.scale.x,
                ui: windows.map(w => ({
                  p: w.g.position.toArray(),
                  q: w.g.quaternion.toArray(),
                  s: w.g.scale.x,
                  mine: w.mine,
                })),
              },
      };
    },
    onLog() {
      refresh();
    },
    update(dt, frame, t) {
      if (state.playing) state.sim += dt * TIME_SCALES[state.rate][0];
      if (mode === 'page') page(t);
      else if (settle) {
        if (!--settle) {
          readHead();
          showPanel();
          if (mode === 'vr') stand();
          else startPlacing();
          world.visible = true;
          refresh();
        }
      } // wait for the first real head pose
      else {
        if (mode === 'ar' && !state.placed) placing(frame);
        sticks(dt);
        if (hold) moveHold(dt);
        else if (grab) moveGrab();
      }
      // the glass glides to the chosen year; when riding, the world sinks so the glass stays level with the person
      const want = (TOP * state.year) / 1000,
        gap = want - glass;
      if (gap) {
        const step = Math.abs(gap) < 0.5 ? gap : clamp(gap * Math.min(1, dt * 7), -900 * dt, 900 * dt);
        glass += step;
        if (carried() && !settle && mode !== 'page') slide(-step);
        fade();
      }
      if (lift) {
        const step = Math.abs(lift) < 0.5 ? lift : lift * Math.min(1, dt * 5);
        lift -= step;
        slide(step);
      }
      race();
      thumb.position.set(
        (SLIDER_X + (SLIDER_WIDTH * state.year) / 1000 - 512) * main.u,
        (main.H / 2 - 61) * main.u,
        0.003,
      );
      if (mode !== 'page') {
        readHead();
        stars.position.copy(head);
        dim.position.copy(head);
        feet.position.set(head.x, 0.01, head.z);
        world.updateMatrixWorld();
        aim(0);
        aim(1);
        [0, 1].forEach(i => {
          const d = drag[i],
            x = target[i];
          if (d && x && x.p === d.p) d.b.drag(x.x);
        });
        // of two overlapping panels the nearer is drawn over the other
        const near = [...windows].sort(
          (a, b) => b.g.position.distanceTo(head) - a.g.position.distanceTo(head),
        );
        near.forEach((w, i) => w.parts.forEach(p => p.setOrder(26 + i * 4)));
        thumb.renderOrder = main.mesh.renderOrder + 2;
        openWindows().forEach(w =>
          w.parts.forEach(p => {
            if (hold)
              return p.hover(
                w === hold.w &&
                  p === w.handle &&
                  p.buttons.find(b => (b.hold === 'move') === (hold.kind === 'move')),
              );
            const x = target.find(q => q && q.p === p && q.b && (q.b.fn || q.b.hold));
            p.hover(x && x.b);
          }),
        );
        const r = target.find(q => q && q.r !== undefined),
          now = r ? r.r : -1;
        if (now !== hovered) {
          hovered = now;
          relabel();
        }
        clock += dt;
        if (clock > (gap ? 0.1 : 0.5)) {
          clock = 0;
          spread();
          if (main.g.visible) paintStatus();
        }
      }
      uniforms.highlight.value = hovered >= 0 ? hovered : state.selected;
    },
  };
  // a handle for tests and for poking about in the browser console
  api.debug = {
    state,
    world,
    main,
    notes,
    setFlow,
    windows,
    get hold() {
      return hold;
    },
    tracks,
    target,
    setYear,
    press,
    refresh,
    get glass() {
      return glass;
    },
  };
  return api;
}
