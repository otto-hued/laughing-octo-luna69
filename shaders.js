// Shaders for the merged geometry. Each kind of mark is one draw call.
// Marks keep a minimum width on screen, so they stay visible when the world is tabletop size.
// Colours are written straight to the screen, as chosen, with no tone mapping.

// Metres per scene unit, read from the world's own transform.
const WORLD_SCALE = 'length(modelMatrix[0].xyz)';

// Frame, drop lines, dashed replies. `track` picks the route's fade from the table.
export const lineShader = slots => ({
  vertexShader: `
    uniform float fade[${slots}];
    uniform float boost;
    attribute vec4 color;
    attribute float track;
    varying vec4 vColor;
    void main() {
      vColor = vec4(color.rgb, min(1., color.a * fade[int(track + .5)] * boost));
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
    }`,
  fragmentShader: `
    varying vec4 vColor;
    void main() {
      if (vColor.a < .004) discard;
      gl_FragColor = vColor;
    }`,
});

// Tubes and markers. `position` is the centre line and `offset.xyz` the way out to the surface.
// mark = (route, fraction along it, kind), where kind is 0 course, 1 reply, 2 climb or marker.
export const solidShader = (slots, routes) => ({
  vertexShader: `
    uniform float fade[${slots}];
    uniform float sent[${routes}];
    uniform float returned[${routes}];
    uniform float beam[${routes}];
    uniform float highlight;
    attribute vec4 offset;
    attribute vec3 color;
    attribute vec3 mark;
    varying vec4 vColor;
    varying vec4 vMark; // fraction, progress, kind, beam
    void main() {
      int route = int(mark.x + .5);
      float progress = 0., solidBeam = 0.;
      if (route < ${routes}) {
        progress = mark.z > .5 ? returned[route] : sent[route];
        solidBeam = beam[route];
      }
      float depth = max(.1, -(viewMatrix * modelMatrix * vec4(position, 1.)).z);
      float minimum = .0009 * (mark.z > 1.5 ? 1.25 : 1.) * depth / (${WORLD_SCALE} * offset.w);
      float lit = abs(highlight - mark.x) < .5 ? 1. : 0.;
      float grow = max(1., minimum) * (1. + .9 * lit);
      vColor = vec4(mix(color, vec3(1.), .35 * lit), fade[route]);
      vMark = vec4(mark.y, progress, mark.z, solidBeam);
      gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position + offset.xyz * grow, 1.);
    }`,
  fragmentShader: `
    varying vec4 vColor;
    varying vec4 vMark;
    void main() {
      if (vColor.a < .1) discard; // routes after the glass show as faint lines only
      vec3 c = vColor.rgb;
      float opacity = .85;
      if (vMark.z < .5) {
        bool reached = vMark.y > 0. && vMark.x <= vMark.y;
        opacity = reached ? .9 : .35;
        if (reached && vMark.w > .5) { c = mix(c, vec3(1.), .7); opacity = 1.; }
      } else if (vMark.z < 1.5) {
        if (vMark.y <= 0. || 1. - vMark.x > vMark.y) discard;
        opacity = .8;
      }
      gl_FragColor = vec4(c, opacity * vColor.a);
    }`,
});

// Packets: discs that face the viewer, bright core and soft halo together.
// A negative alpha means halo only, used for the glow where a message lands.
export const packetShader = {
  vertexShader: `
    attribute vec4 place; // position, radius
    attribute vec4 tint;
    varying vec2 vPoint;
    varying vec4 vColor;
    varying float vGlowOnly;
    void main() {
      vGlowOnly = tint.a < 0. ? 1. : 0.;
      vColor = vec4(tint.rgb, abs(tint.a));
      vec4 centre = viewMatrix * modelMatrix * vec4(place.xyz, 1.);
      float depth = max(.05, -centre.z);
      float radius = max(place.w * ${WORLD_SCALE}, depth * .0011 * (1. + place.w * .16));
      centre.xyz *= 1. - min(.5, radius / depth); // step in front of the tube it rides on
      vPoint = position.xy * 2.4;
      centre.xy += position.xy * radius * 2.4;
      gl_Position = projectionMatrix * centre;
    }`,
  fragmentShader: `
    varying vec2 vPoint;
    varying vec4 vColor;
    varying float vGlowOnly;
    void main() {
      float d = length(vPoint);
      if (d > 2.4) discard;
      float halo = (1. - d / 2.4) * (1. - d / 2.4);
      float alpha = vGlowOnly > .5 ? halo : max(1. - smoothstep(.9, 1.05, d), halo * .75);
      gl_FragColor = vec4(vColor.rgb, vColor.a * alpha);
    }`,
};

// Labels: pieces of one texture, the same size to the eye at any distance.
export const labelShader = {
  vertexShader: `
    attribute vec4 place; // position, height as an angle
    attribute vec4 crop;
    attribute vec3 style; // width over height, opacity, vertical nudge
    varying vec2 vUv;
    varying float vAlpha;
    void main() {
      vec2 corner = position.xy * .5 + .5;
      vUv = crop.xy + corner * crop.zw;
      vAlpha = style.y;
      vec4 anchor = viewMatrix * modelMatrix * vec4(place.xyz, 1.);
      float size = place.w * max(.25, -anchor.z);
      anchor.xy += vec2(.35 + corner.x * style.x, corner.y - .2 + style.z) * size;
      gl_Position = projectionMatrix * anchor;
    }`,
  fragmentShader: `
    uniform sampler2D map;
    varying vec2 vUv;
    varying float vAlpha;
    void main() {
      vec4 texel = texture2D(map, vUv);
      if (texel.a < .01) discard;
      gl_FragColor = vec4(texel.rgb, texel.a * vAlpha);
    }`,
};
