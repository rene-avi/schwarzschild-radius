import assert from 'node:assert/strict';
import { fragmentShader } from '../src/shaders/blackhole.js';
import { evaluate, functionBody, assignment } from './glsl-subset.mjs';

export const galaxyBody = functionBody(fragmentShader, 'galaxyLight');
export const emberwheel = evaluate(assignment(galaxyBody, 'emberwheel'));
export const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const add = (a, b) => a.map((v, i) => v + b[i]);
const mul = (a, s) => a.map(v => v * s);
const normalize = a => mul(a, 1 / Math.hypot(...a));
const east = normalize([ -emberwheel[2], 0, emberwheel[0] ]);
const north = evaluate('cross(east, emberwheel)', { east, emberwheel });

// Interpret only declarations, guarded statements and returns; reject unknown syntax.
export function runGLSL(body, inputs, hooks = {}) {
  const values = { ...inputs };
  const functions = { exp: Math.exp, log: Math.log, ...hooks };
  const expr = source => evaluate(source, values, functions);
  function statement(source) {
    source = source.trim();
    if (source.startsWith('if')) {
      const start = source.indexOf('(');
      let end = start + 1, depth = 1;
      for (; depth && end < source.length; end++) depth += Number(source[end] === '(') - Number(source[end] === ')');
      assert.equal(depth, 0);
      if (!expr(source.slice(start + 1, end - 1))) return;
      return statement(source.slice(end));
    }
    if (source.startsWith('return ')) return { value: expr(source.slice(7)) };
    source = source.replace(/^(?:const\s+)?(?:float|vec[234])\s+/, '');
    let start = 0, depth = 0;
    for (let i = 0; i <= source.length; i++) {
      if (source[i] === '(') depth++;
      if (source[i] === ')') depth--;
      if (i === source.length || (source[i] === ',' && depth === 0)) {
        const match = /^(\w+)\s*=\s*([\s\S]+)$/.exec(source.slice(start, i).trim());
        assert.ok(match, `supported GLSL assignment: ${source}`);
        values[match[1]] = expr(match[2]);
        start = i + 1;
      }
    }
  }
  for (const source of body.split(';')) {
    if (!source.trim()) continue;
    const result = statement(source);
    if (result) return { ...result, values };
  }
  assert.fail('GLSL function did not return');
}

export function galaxy(ray, dx, dy, hooks = {}) {
  const blackbody = kelvin => runGLSL(functionBody(fragmentShader, 'blackbody'), { kelvin }).value;
  return runGLSL(galaxyBody, { ray, dx, dy }, { blackbody, skyNoise: () => 0.5, ...hooks });
}

// Disk-plane coordinates and exact directional derivatives of the normalized ray.
export function sourcePoint(x, y, step = 0) {
  const ca = Math.sqrt(3) / 2, sa = 0.5, ratio = 0.55;
  const uv = [ca * x - sa * ratio * y, sa * x + ca * ratio * y];
  const v = add(emberwheel, add(mul(east, uv[0]), mul(north, uv[1])));
  const norm = Math.hypot(...v), ray = normalize(v);
  const derivative = (u, v) => {
    const tangent = add(mul(east, u), mul(north, v));
    return mul(add(tangent, mul(ray, -dot(ray, tangent))), step / norm);
  };
  return { ray, dx: derivative(ca, sa), dy: derivative(-sa * ratio, ca * ratio) };
}

export const sample = (x, y, step = 0, hooks) => {
  const { ray, dx, dy } = sourcePoint(x, y, step);
  return galaxy(ray, dx, dy, hooks);
};
