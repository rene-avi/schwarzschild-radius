import assert from 'node:assert/strict';
import { GEODESIC as G, traceRay } from '../src/geodesic.js';
import { fragmentShader } from '../src/shaders/blackhole.js';
import { evaluate, functionBody, assignment } from './glsl-subset.mjs';

export const pixel = 8.5e-4;
const main = functionBody(fragmentShader, 'main');
const start = main.includes('float weakImpact') ? main.indexOf('float weakImpact') : main.indexOf('vec3 coordinateRay');
const block = main.slice(start, main.indexOf('vec3 weakSkyRay'));
const names = [...block.matchAll(/\b(?:float|vec[234])\s+(\w+)\s*=/g)].map(match => match[1]);
const expressions = names.map(name => [name, assignment(block, name)]);
const float32 = value => Array.isArray(value) ? value.map(Math.fround) : Math.fround(value);

export function shortcut(r, b, L, outward = false, singlePrecision = false) {
  const lapse = Math.sqrt(1 - L / r), sinPsi = Math.min(1, b * lapse / r);
  const mu = (outward ? -1 : 1) * Math.sqrt(Math.max(0, 1 - sinPsi ** 2));
  const env = { radial: [1, 0, 0], transverse: [0, sinPsi, 0], tangent: [0, 1, 0],
    mu, lapse, observerRadius: r, impact: b, uLensing: L, PI: Math.PI };
  const inversesqrt = value => Array.isArray(value) ? value.map(v => 1 / Math.sqrt(v)) : 1 / Math.sqrt(value);
  for (const [name, expression] of expressions) {
    const value = evaluate(expression, env, { inversesqrt });
    env[name] = singlePrecision ? float32(value) : value;
  }
  return env;
}

export function reference(r, b, L, outward = false, stepScale = 0.025) {
  const angle = Math.asin(Math.min(1, b * Math.sqrt(1 - L / r) / r));
  const ray = traceRay({ r, psi: outward ? Math.PI - angle : angle, L, stepScale });
  assert.ok(ray.escaped && !ray.exhausted, `reference escaped r=${r} b=${b} L=${L}`);
  return [...ray.direction, 0];
}

export function signedError(actual, expected) {
  return Math.atan2(expected[1] * actual[0] - expected[0] * actual[1],
    expected[0] * actual[0] + expected[1] * actual[1]);
}

export function angularError(actual, expected) {
  const norm = Math.hypot(...actual);
  return 2 * Math.asin(Math.min(1, Math.hypot(...actual.map((v, i) => v / norm - expected[i])) / 2));
}

export function impacts(r, L, count = 32) {
  const maximum = r / Math.sqrt(1 - L / r);
  if (maximum < G.weakStart) return [];
  const values = Array.from({ length: count + 1 }, (_, i) => G.weakStart + (maximum - G.weakStart) * i / count);
  for (const b of [G.weakStart, G.weakEnd, G.weakStart + 1e-5, G.weakEnd - 1e-5, G.weakEnd + 1e-5, 20]) {
    if (b >= G.weakStart && b <= maximum) values.push(b);
  }
  // Inward desktop view, including its framing offset, edge midpoints and corners.
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
    const rho = Math.tan(G.halfFov) * Math.hypot((x + 0.13) * 1440 / 900, y);
    const b = maximum * rho / Math.hypot(1, rho);
    if (b >= G.weakStart) values.push(b);
  }
  return [...new Set(values)].sort((a, b) => a - b);
}
