import test from 'node:test';
import assert from 'node:assert/strict';
import { GEODESIC as G, traceRay } from '../src/geodesic.js';
import { fragmentShader } from '../src/shaders/blackhole.js';
import { evaluate, functionBody, assignment } from './glsl-subset.mjs';
import { shortcut, reference, angularError, impacts, pixel } from './weak-field.mjs';

const main = functionBody(fragmentShader, 'main');
const blend = assignment(main.slice(main.indexOf('outgoing = normalize(mix(')), 'outgoing');

test('actual GLSL weak sky and both seam endpoints agree within one pixel', () => {
  let maximum = 0, samples = 0;
  for (const L of [0, 1, 2]) for (const r of [11, 13, 23, 40, 65]) {
    for (const b of impacts(r, L, 128)) for (const outward of [false, true]) {
      const expected = reference(r, b, L, outward);
      const env = shortcut(r, b, L, outward);
      const error = angularError(env.weakRay, expected);
      assert.ok(error < pixel, `r=${r} b=${b} L=${L} outward=${outward}: ${error} rad = ${error / pixel} pixels`);
      const mixed = evaluate(blend, { outgoing: expected, weakRay: env.weakRay, impact: b });
      assert.ok(angularError(mixed, expected) < pixel, `actual blend r=${r} b=${b} L=${L} outward=${outward}`);
      maximum = Math.max(maximum, error);
      samples++;
    }
  }
  console.log(`weak sky: ${samples} samples; max=${maximum} rad (${maximum / pixel} px); seam=${G.weakStart}–${G.weakEnd}`);
});

test('weak sky covers every lensing slider value and the full escaping radius domain', () => {
  let maximum = 0, roundedMaximum = 0, convergence = 0, samples = 0;
  for (let slider = 0; slider <= 200; slider++) {
    const L = slider / 100, b = G.weakStart;
    const closest = 2 * b / Math.sqrt(3) * Math.cos(Math.acos(-3 * Math.sqrt(3) * L / (2 * b)) / 3);
    // Below this outer turning radius, b >= weakStart is forbidden or captured.
    const radii = [closest, closest + 1e-5, ...[0.01, 0.1, 0.3, 0.6, 1].map(t => closest + (G.maximumRadius - closest) * t)];
    for (const r of radii) for (const impact of impacts(r, L, 8)) for (const outward of [false, true]) {
      const expected = reference(r, impact, L, outward);
      const error = angularError(shortcut(r, impact, L, outward).weakRay, expected);
      assert.ok(error < pixel, `slider=${slider} r=${r} b=${impact} outward=${outward}: ${error} rad`);
      maximum = Math.max(maximum, error);
      // Round every GLSL assignment as a separate sensitivity check, not a GPU substitute.
      const rounded = angularError(shortcut(r, impact, L, outward, true).weakRay, expected);
      assert.ok(rounded < pixel, `rounded assignments slider=${slider} r=${r} b=${impact}: ${rounded} rad`);
      roundedMaximum = Math.max(roundedMaximum, rounded);
      if (slider % 20 === 0) {
        const delta = angularError(reference(r, impact, L, outward, 0.0125), expected);
        assert.ok(delta < 1e-6, `refined reference r=${r} b=${impact} L=${L}: ${delta}`);
        convergence = Math.max(convergence, delta);
      }
      samples++;
    }
  }
  console.log(`weak full domain: ${samples} rays; max=${maximum} rad; rounded=${roundedMaximum}; reference delta=${convergence}`);
});

test('weak lanes stay finite in the strong field and retain both derivative joins', () => {
  for (const L of [0, 0.5, 1, 2]) for (const r of [1.03, 2.06, 3, 8, 23, 65]) {
    if (r <= L) continue;
    const maximum = r / Math.sqrt(1 - L / r);
    for (const fraction of [1e-5, 0.01, 0.5, 0.999999, 1]) for (const outward of [false, true]) {
      const ray = shortcut(r, maximum * fraction, L, outward).weakRay;
      assert.ok(ray.every(Number.isFinite), `finite unused lane r=${r} L=${L} fraction=${fraction}`);
      assert.ok(Math.abs(Math.hypot(...ray) - 1) < 1e-12);
    }
  }
  assert.match(main, /bool weakShortcut\s*=\s*impact >= [\d.]+ && !captured && !integrateWorld;/);
  const weakDerivatives = main.indexOf('dFdx(weakSkyRay)');
  const split = main.indexOf('if (!weakShortcut)');
  const rejoin = main.indexOf('outgoing = normalize(mix(');
  const derivatives = main.indexOf('dFdx(skyRay)');
  assert.ok(weakDerivatives >= 0 && weakDerivatives < split && split < rejoin && rejoin < derivatives);
  assert.match(main.slice(derivatives), /skyDx = weakSkyDx;\s*skyDy = weakSkyDy;/);
});

test('weak seam agrees with the shipping integrator in every quality mode', () => {
  for (const quality of ['high', 'balanced', 'performance']) {
    let maximum = 0;
    for (const L of [0, 0.5, 1, 1.5, 2]) for (const r of [9, 11, 13, 23, 40, 65]) {
      for (const b of [G.weakStart, (G.weakStart + G.weakEnd) / 2, G.weakEnd]) {
        if (b > r / Math.sqrt(1 - L / r)) continue;
        for (const outward of [false, true]) {
          const angle = Math.asin(Math.min(1, b * Math.sqrt(1 - L / r) / r));
          const ray = traceRay({ r, psi: outward ? Math.PI - angle : angle, L, quality });
          assert.ok(ray.escaped && !ray.exhausted);
          const error = angularError(shortcut(r, b, L, outward).weakRay, [...ray.direction, 0]);
          assert.ok(error < pixel, `${quality} seam r=${r} b=${b} L=${L} outward=${outward}: ${error} rad`);
          maximum = Math.max(maximum, error);
        }
      }
    }
    console.log(`weak shipping seam ${quality}: ${maximum} rad (${maximum / pixel} px)`);
  }
});
