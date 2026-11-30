import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { fragmentShader, kerrFragmentShader } from '../src/shaders/blackhole.js';
import { ObservatoryCamera } from '../src/camera.js';
import { shortcutForCode, allowsShortcut } from '../src/shortcuts.js';
import { GEODESIC, traceRay, shadowAngularRadius } from '../src/geodesic.js';
import { functionBody } from './glsl-subset.mjs';
import { galaxyBody, emberwheel, galaxy, sample, sourcePoint, dot } from './galaxy-glsl.mjs';

const close = (a, b, tolerance = 1e-12) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);

test('galaxy surface brightness follows only the stated smooth-profile widening at derivative scales 0.25, 1, 4', () => {
  const peak = sample(0, 0).value;
  for (const radius of [0, 0.02, 0.05]) {
    for (const factor of [0.25, 1, 4]) {
      // At r=0 detail vanishes; elsewhere all three footprints suppress spiral detail.
      const step = (radius === 0 ? 0.0004 : 0.02) * factor;
      const result = sample(radius, 0, step);
      close(result.values.resolved, 0);
      const variance = 2 * step ** 2 / 12;
      const scale = 0.03 / 1.67834699;
      const component = s => Math.exp(-radius / Math.sqrt(s * s + variance)) * s * s / (s * s + variance);
      // Isolate emission independently of the colour fit, keeping the full shader return.
      const white = sample(radius, 0, step, { blackbody: () => [1, 1, 1] });
      const expected = 0.45 * (0.65 * component(scale) + 0.35 * component(0.004));
      for (const channel of white.value) close(channel, expected);
      assert.ok(result.value.every(Number.isFinite));
    }
  }
  close(Math.max(...peak), 0.45);
  // Resolved radiance is independent of tiny footprints, including sheared Jacobians.
  const { ray } = sourcePoint(0.02, 0.005);
  const base = galaxy(ray, [0, 0, 0], [0, 0, 0]).value;
  for (const factor of [0.25, 1, 4]) {
    const result = galaxy(ray, [1e-8 * factor, 2e-8 * factor, 0], [0, 1e-9 * factor, 1e-8 * factor]);
    result.value.forEach((v, i) => close(v, base[i], 1e-9));
  }
});

test('galaxy cone rejection is exact black and performs no noise or other helper work', () => {
  const forbidden = () => assert.fail('outside cone must not evaluate detail or colour');
  for (const ray of [emberwheel.map(v => -v), [1, 0, 0], [0, 1, 0], sourcePoint(0.12, 0).ray]) {
    let noiseCalls = 0;
    const result = galaxy(ray, [NaN, NaN, NaN], [NaN, NaN, NaN], {
      skyNoise: () => { noiseCalls++; return 0.5; }, blackbody: forbidden,
      exp: forbidden, log: forbidden, atan: forbidden, normalize: forbidden, cross: forbidden,
    });
    assert.deepEqual(result.value, [0, 0, 0]);
    assert.equal(noiseCalls, 0);
    assert.deepEqual(Object.keys(result.values).sort(), ['den', 'dx', 'dy', 'emberwheel', 'halfLightRadius', 'peakBrightness', 'ray']);
  }
});

test('galaxy centre peaks, disk half-light radius and projected axis ratio match the source model', () => {
  const centre = sample(0, 0);
  close(centre.values.axisRatio, 0.55);
  const scale = centre.values.scale;
  close(1 - Math.exp(-0.03 / scale) * (1 + 0.03 / scale), 0.5, 1e-8);
  for (const radius of [0.002, 0.008, 0.015, 0.03, 0.06, 0.08]) {
    for (let i = 0; i < 24; i++) {
      const angle = 2 * Math.PI * i / 24;
      const result = sample(radius * Math.cos(angle), radius * Math.sin(angle));
      assert.ok(Math.max(...result.value) < Math.max(...centre.value), `centre brighter than r=${radius} angle=${angle}`);
      close(result.values.profile, Math.exp(-radius / scale));
    }
    const major = sample(radius, 0).values.uv, minor = sample(0, radius).values.uv;
    close(Math.hypot(...minor) / Math.hypot(...major), 0.55);
  }
  assert.ok(sample(0.08, 0).value[0] > 0);
  assert.deepEqual(sample(0.09, 0).value, [0, 0, 0]);
  assert.ok(Math.max(...sample(0.09 - 1e-7, 0).value) < 1e-10, 'truncation approaches zero softly');
});

test('galaxy has two logarithmic arms with inner dust lanes and separately filtered blue knots', () => {
  let peaks = 0;
  const ring = [];
  for (let i = 0; i < 180; i++) {
    const angle = 2 * Math.PI * i / 180;
    const result = sample(0.03 * Math.cos(angle), 0.03 * Math.sin(angle));
    const opposite = sample(-0.03 * Math.cos(angle), -0.03 * Math.sin(angle));
    close(result.values.arms, opposite.values.arms);
    close(result.values.dust, opposite.values.dust);
    ring.push(result.values.arms);
  }
  for (let i = 0; i < ring.length; i++) if (ring[i] > ring[(i + 179) % 180] && ring[i] > ring[(i + 1) % 180]) peaks++;
  assert.equal(peaks, 2);
  const angle = 0.7, r1 = 0.02, r2 = 0.05;
  close(sample(r1 * Math.cos(angle), r1 * Math.sin(angle)).values.arms,
    sample(r2 * Math.cos(angle + 2.8 * Math.log(r2 / r1)), r2 * Math.sin(angle + 2.8 * Math.log(r2 / r1))).values.arms);
  const arm = sample(0.03, 0), innerDust = sample(0.03 * Math.exp(-0.45 / 5.6), 0);
  close(arm.values.arms, 1);
  close(innerDust.values.dust, 1);
  assert.ok(innerDust.values.lanes < arm.values.lanes);
  const blue = sample(0.03, 0, 0, { skyNoise: () => 0.9 });
  assert.ok(blue.values.armLight[2] > blue.values.armLight[0]);
  for (const [step, expected] of [[0, 2], [0.001, 1], [0.004, 0], [0.1, 0]]) {
    let calls = 0;
    const result = sample(0.03, 0, step, { skyNoise: () => { calls++; return 0.7; } });
    assert.equal(calls, expected);
    if (step >= 0.004) close(result.values.resolved, 0);
  }
  assert.ok(Math.max(...sample(0, 0, 1).value) < Math.max(...sample(0, 0).value) / 100,
    'unresolved high-order images dilute rather than sparkle');
});

test('both metrics reuse the identical galaxy and sky call without new ray derivatives', () => {
  assert.equal(functionBody(kerrFragmentShader, 'galaxyLight'), galaxyBody);
  assert.equal(functionBody(kerrFragmentShader, 'skyColor'), functionBody(fragmentShader, 'skyColor'));
  for (const shader of [fragmentShader, kerrFragmentShader]) {
    assert.match(shader, /uniform float uGalaxy;/);
    const sky = functionBody(shader, 'skyColor');
    assert.match(sky, /if \(uGalaxy > 0\.5\) skyLight \+= galaxyLight\(ray, dx, dy\);/);
    assert.equal((sky.match(/galaxyLight\(/g) || []).length, 1);
  }
  assert.doesNotMatch(galaxyBody, /dFdx|dFdy|pixelAngle|uPixelRatio|uLensing|uCameraPosition/);
});

test('galaxy starts hidden and button, G and debug share state, uniform and accessible label updates', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const sceneSource = readFileSync(new URL('../src/scene.js', import.meta.url), 'utf8');
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.match(sceneSource, /uGalaxy: \{ value: 0 \}/);
  assert.match(main, /let galaxy = false;/);
  assert.match(main, /mission: \{ open: ui\.missionOpen, running: missionRunning \}, galaxy,/);
  assert.match(uiSource, /<div class="alignment-row">\s*<button class="alignment-button" data-action="align" aria-label="Align a background star"><span>Align star<\/span><kbd>E<\/kbd><\/button>\s*<button class="alignment-button galaxy-button" data-action="galaxy" aria-pressed="false" aria-label="Background galaxy"><span>Galaxy<\/span><span class="galaxy-state">OFF<\/span><kbd>G<\/kbd><\/button>\s*<\/div>/);
  assert.equal((main.match(/\bgalaxy\s*=(?!=)/g) || []).length, 2, 'only initialization and shared setter assign visibility');
  for (const metric of ['schwarzschild', 'kerr']) {
    const button = { pressed: 'false', word: { textContent: 'OFF' },
      setAttribute(name, value) { assert.equal(name, 'aria-pressed'); this.pressed = value; },
      querySelector(selector) { assert.equal(selector, '.galaxy-state'); return this.word; } };
    const hud = { querySelector(selector) { assert.equal(selector, '[data-action="galaxy"]'); return button; } };
    let notice, alignments = 0;
    const ui = { setGalaxy: new Function('hud', `return function(shown) {${functionBody(uiSource, 'setGalaxy')}}`)(hud),
      setNotice(value) { notice = value; } };
    const scene = { uniforms: { uGalaxy: { value: 0 }, uLayers: { value: {} } } };
    const camera = { alignGalaxy() { alignments++; } };
    const controls = new Function('scene', 'ui', 'camera', 'metric', `
      ${main.match(/let galaxy = false;/)[0]}
      let worldsLayer = true;
      function setGalaxy(value) {${functionBody(main, 'setGalaxy')}}
      function action(type) {${functionBody(main, 'action')}}
      function setLayers(values) {${functionBody(main, 'setLayers')}}
      return { action, setLayers, getGalaxy: () => galaxy };
    `)(scene, ui, camera, metric);
    const check = expected => {
      assert.equal(controls.getGalaxy(), expected);
      assert.equal(scene.uniforms.uGalaxy.value, Number(expected));
      assert.equal(button.pressed, String(expected));
      assert.equal(button.word.textContent, expected ? 'ON' : 'OFF');
    };
    check(false);
    controls.action('galaxy'); check(true);
    assert.equal(notice, 'EMBERWHEEL · background galaxy shown');
    controls.action('galaxy'); check(false);
    assert.equal(notice, 'EMBERWHEEL · background galaxy hidden');
    assert.equal(alignments, 0, 'button never moves camera');
    controls.action('alignGalaxy'); check(true);
    controls.action('alignGalaxy'); check(true);
    assert.equal(alignments, 2);
    assert.equal(notice, 'GALACTIC ALIGNMENT · Emberwheel forms an Einstein ring');
    for (const value of [false, true, false]) {
      controls.setLayers({ galaxy: value }); check(value);
      assert.equal(notice, `EMBERWHEEL · background galaxy ${value ? 'shown' : 'hidden'}`);
    }
    for (const galaxy of [1, 0, null, 'true']) { controls.setLayers({ galaxy }); check(false); }
    assert.equal(alignments, 2, 'debug never moves camera');
  }
});

test('G enables and aligns the orbit camera on the GLSL galaxy axis and preserves E and input guards', () => {
  const previous = globalThis.window;
  globalThis.window = new EventTarget();
  const camera = new ObservatoryCamera(new EventTarget());
  try {
    for (const mode of ['fly', 'cinematic', 'orbit']) {
      camera.setMode(mode);
      camera.freeYaw = 0.4; camera.freePitch = -0.2;
      camera.alignGalaxy();
      assert.equal(camera.mode, 'orbit');
      close(camera.position.length(), 35);
      assert.ok(camera.position.clone().normalize().negate().dot(new Vector3(...emberwheel)) > 0.999999);
      assert.ok(camera.forward.dot(new Vector3(...emberwheel)) > 0.999999);
      assert.equal(camera.gazeYaw, 0); assert.equal(camera.gazePitch, 0);
      camera.update(1);
      assert.ok(camera.position.clone().normalize().negate().dot(new Vector3(...emberwheel)) > 0.999999);
    }
    camera.alignStar();
    close(camera.theta, 0); close(camera.elevation, Math.atan2(5.8, 21));
  } finally { camera.destroy(); globalThis.window = previous; }
  assert.equal(shortcutForCode('KeyG').action, 'alignGalaxy');
  assert.equal(shortcutForCode('KeyG').description, 'Show and align the background galaxy');
  assert.equal(shortcutForCode('KeyE').action, 'align');
  assert.equal(allowsShortcut({ code: 'KeyG', target: { tagName: 'INPUT', type: 'text' } }), false);
  assert.equal(allowsShortcut({ code: 'KeyG', target: { ownerDocument: { querySelector: () => ({}) } } }), false);
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /case 'alignGalaxy':\s*setGalaxy\(true\);\s*camera.alignGalaxy\(\);\s*ui.setNotice\('GALACTIC ALIGNMENT · Emberwheel forms an Einstein ring'\);\s*break;/);
});

test('traceRay locates both default-view galaxy centre images for host frame comparison', () => {
  const theta = 0.05, elevation = 0.23, r = 23;
  const radial = [Math.sin(theta) * Math.cos(elevation), Math.sin(elevation), Math.cos(theta) * Math.cos(elevation)];
  const right = [Math.cos(theta), 0, -Math.sin(theta)];
  const up = [-Math.sin(theta) * Math.sin(elevation), Math.cos(elevation), -Math.cos(theta) * Math.sin(elevation)];
  const beta = Math.acos(-dot(radial, emberwheel));
  const tangent = emberwheel.map((v, i) => (v + radial[i] * Math.cos(beta)) / Math.sin(beta));
  close(beta, 0.1);
  close(Math.atan2(dot(tangent, right), dot(tangent, up)), 40 * Math.PI / 180);
  const solve = (sign, stepScale = 0.025) => {
    let lo = 0.2, hi = 0.5;
    const target = sign * beta;
    for (let i = 0; i < 45; i++) {
      const psi = (lo + hi) / 2;
      const ray = traceRay({ r, psi, stepScale });
      assert.ok(ray.escaped && !ray.exhausted);
      const angle = Math.atan2(ray.direction[1], -ray.direction[0]);
      if (angle < target) lo = psi; else hi = psi;
    }
    const psi = (lo + hi) / 2, ray = traceRay({ r, psi, stepScale });
    close(Math.atan2(ray.direction[1], -ray.direction[0]), target);
    const outgoing = radial.map((v, i) => v * ray.direction[0] + sign * tangent[i] * ray.direction[1]);
    assert.ok(dot(outgoing, emberwheel) > 0.999999999999);
    const scale = 450 / Math.tan(GEODESIC.halfFov), rho = Math.tan(psi) * scale;
    return { psi, radialPixels: rho, x: 720 - 0.065 * 1440 + sign * rho * dot(tangent, right),
      y: 450 - sign * rho * dot(tangent, up), escapedDirection: outgoing };
  };
  const primary = solve(1), counter = solve(-1);
  for (const [sign, image] of [[1, primary], [-1, counter]]) {
    const refined = solve(sign, 0.0125);
    assert.ok(Math.hypot(image.x - refined.x, image.y - refined.y) < 0.01);
    assert.ok(image.radialPixels > Math.tan(shadowAngularRadius(r)) * 450 / Math.tan(GEODESIC.halfFov));
  }
  assert.ok(primary.x > 626.4 && primary.x < 1140 && primary.y < 450);
  assert.ok(counter.x < 626.4 && counter.y > 450 && counter.y < 900);
  mkdirSync(new URL('../tmp/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../tmp/h1-image-positions.json', import.meta.url), JSON.stringify({
    viewport: [1440, 900], coordinateOrigin: 'top left; continuous pixel coordinates',
    holeCentre: [626.4, 450], camera: { r, theta, elevation }, direction: emberwheel,
    sourceOffsetRadians: beta, sourcePositionAngleDegrees: 40, halfLightRadius: 0.03, peakBrightness: 0.45,
    method: 'Schwarzschild traceRay, stepScale 0.025, bisection; refined 0.0125 within 0.01 px; no disk occlusion',
    primary, counter,
  }, null, 2) + '\n');
  console.log(`Emberwheel centre images: primary (${primary.x.toFixed(3)}, ${primary.y.toFixed(3)}), counter (${counter.x.toFixed(3)}, ${counter.y.toFixed(3)}) px`);
});
