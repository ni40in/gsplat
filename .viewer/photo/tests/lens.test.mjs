import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { optics } from '../lens.mjs';

const forest = {
  C: [1, 0, 1], size: [800, 1000], p: [0, 0], z: 4, F: 2, q: 0,
  farSigma: .007, swirl: 1.35, curvature: .12, falloff: 1.6,
};
const det = ([xx, xy, yy]) => xx * yy - xy * xy;

// Independent double-precision reference. Rotate the two diagonal variances
// from radial/tangential coordinates into the image, then add the input C.
function reference({ C, size, p: [x, y], z, F, q, farSigma, swirl, curvature, falloff }) {
  if (z <= 0 || !farSigma || det(C) <= 0) return [...C, 1];
  const radius = Math.min(1, 2 * Math.hypot(x, y) / Math.hypot(...size));
  const depth = F * (1 + curvature * radius ** 2) / (1 + curvature * q ** 2);
  const radial = Math.min(.025, farSigma * Math.abs(1 - depth / z));
  const tangent = Math.min(.025, radial * (1 + swirl * radius ** falloff));
  const a = (size[1] * radial) ** 2, b = (size[1] * tangent) ** 2;
  const angle = Math.atan2(y, x), s = Math.sin(angle), c = Math.cos(angle);
  const out = [C[0] + a*c*c + b*s*s, C[1] + (a-b)*s*c, C[2] + a*s*s + b*c*c];
  return [...out, Math.sqrt(det(C) / det(out))];
}

const cases = {
  center: {},
  right: { p: [400, 0] },
  top: { p: [0, 400] },
  diagonal: { p: [300, 300] },
  reflected: { p: [300, -300] },
  round: { p: [300, 300], swirl: 0 },
  foreground: { z: 1 },
  distant: { z: 1e6 },
  manual: { z: 2, p: [200, 250] },
  locked: { z: 2, p: [200, 250], q: .5 },
  flat: { z: 2, p: [400, 500], curvature: 0 },
  closed: { farSigma: 0, C: [3, -.4, 2], p: [400, 500] },
  corner: { p: [400, 500] },
  outside: { p: [800, 1000] },
  near: { z: .001, p: [400, 500] },
  tangentLimit: { z: 1, p: [400, 0], swirl: 3, curvature: .4, falloff: .5 },
  tilted: { C: [3, -.4, 2], p: [282, -375], curvature: -.4, q: .2, falloff: 4 },
  rescaled: { C: [12, -1.6, 8], p: [564, -750], size: [1600, 2000],
    z: 400, F: 200, curvature: -.4, q: .2, falloff: 4 },
  garden: { p: [-410, 173], size: [1920, 1080], C: [.24, .1, .2],
    farSigma: .0055, swirl: .22, curvature: .03, falloff: 2 },
  behind: { z: -1 },
  zeroDepth: { z: 0 },
  singular: { C: [1, 1, 1] },
  indefinite: { C: [1, 2, 1] },
};
const entries = Object.entries(cases).map(([name, values]) => [name, { ...forest, ...values }]);
const result = Object.fromEntries(entries.map(([name, input]) => [name, reference(input)]));

function close(actual, expected, label, tolerance = 1e-11) {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)),
    `${label} expected ${expected}, got ${actual}`);
}

test('Forest center is circular with variance 13.25', () => {
  assert.deepEqual(result.center.slice(0, 3), [13.25, 0, 13.25]);
  close(result.center[3], 1 / 13.25, 'peak');
});

test('reciprocal depth strengthens foreground blur and approaches farSigma at infinity', () => {
  assert.equal(result.foreground[0] - 1, 4 * (result.center[0] - 1));
  close(Math.sqrt(result.distant[0] - 1), forest.size[1] * forest.farSigma, 'far sigma', 3e-6);
});

test('peripheral ellipses rotate with azimuth and become round at zero swirl', () => {
  const [xx, xy, yy] = result.right;
  assert.ok(yy > xx && xy === 0);
  close(result.top[0], yy, 'top xx');
  close(result.top[2], xx, 'top yy');
  assert.ok(result.diagonal[1] < 0);
  close(result.reflected[1], -result.diagonal[1], 'reflection');
  close(result.round[0], result.round[2], 'round');
  assert.equal(result.round[1], 0);
});

test('curvature preserves locked off-axis focus while manual focus stays on axis', () => {
  assert.ok(result.manual[0] > 1 && result.manual[3] < 1);
  assert.deepEqual(result.locked, [1, 0, 1, 1]);
  assert.deepEqual(result.flat, [1, 0, 1, 1]);
});

test('aperture bypass, invalid depths and invalid determinants preserve the input', () => {
  for (const key of ['closed', 'behind', 'zeroDepth', 'singular', 'indefinite']) {
    assert.deepEqual(result[key], [...(cases[key].C ?? forest.C), 1]);
  }
});

test('radius stops at the image diagonal and each sigma stops at 2.5% of height', () => {
  assert.deepEqual(result.outside, result.corner);
  close(result.near[0], 626, 'near xx');
  close(result.near[2], 626, 'near yy');
  assert.ok(result.tangentLimit[0] < 626);
  close(result.tangentLimit[2], 626, 'tangential cap');
});

test('doubling the image scales covariance by four, changing scene units preserves gain', () => {
  for (let i = 0; i < 3; i++) close(result.rescaled[i], 4 * result.tilted[i], 'resolution');
  close(result.rescaled[3], result.tilted[3], 'gain');
});

test('positive-definite covariances preserve integrated opacity before compositing', () => {
  for (const [name, { C }] of entries) {
    if (det(C) <= 0) continue;
    const out = result[name], peak = .63;
    assert.ok(out[3] > 0 && out[3] <= 1, name);
    close(peak * out[3] * Math.sqrt(det(out)), peak * Math.sqrt(det(C)), name);
  }
});

test('WebGL2 transform feedback matches the reference for every covariance and opacity', async t => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true,
    args: ['--disable-background-networking', '--disable-sync'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true });
  const actual = await page.evaluate(({ optics, entries }) => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw Error('WebGL2 unavailable');
    const program = gl.createProgram();
    function attach(type, source) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    attach(gl.VERTEX_SHADER, optics + `
      uniform vec3 covariance;
      uniform vec2 pixel, dimensions;
      uniform float depth;
      out vec4 sampleResult;
      void main() {
        vec3 C = covariance;
        float gain = exposeLens(C, pixel, dimensions, depth);
        sampleResult = vec4(C, gain);
        gl_Position = vec4(0., 0., 0., 1.);
        gl_PointSize = 1.;
      }`);
    attach(gl.FRAGMENT_SHADER, 'out vec4 color; void main(){color = vec4(0.);}');
    gl.transformFeedbackVaryings(program, ['sampleResult'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const uniform = key => gl.getUniformLocation(program, key);
    const target = gl.TRANSFORM_FEEDBACK_BUFFER;
    const buffer = gl.createBuffer(), values = new Float32Array(4 * entries.length);
    gl.bindBufferBase(target, 0, buffer);
    gl.bufferData(target, values.byteLength, gl.STREAM_READ);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    for (const [, v] of entries) {
      gl.uniform4f(uniform('photoLens'), v.farSigma, v.swirl, v.curvature, v.falloff);
      gl.uniform2f(uniform('photoFocus'), v.F, v.q);
      gl.uniform3fv(uniform('covariance'), v.C);
      gl.uniform2fv(uniform('pixel'), v.p);
      gl.uniform2fv(uniform('dimensions'), v.size);
      gl.uniform1f(uniform('depth'), v.z);
      gl.drawArrays(gl.POINTS, 0, 1);
    }
    gl.endTransformFeedback();
    gl.getBufferSubData(target, 0, values);
    const error = gl.getError();
    if (error || gl.isContextLost()) throw Error('WebGL feedback failed ' + error);
    return Array.from(values);
  }, { optics, entries });
  entries.forEach(([name], index) => {
    result[name].forEach((value, i) => {
      const tolerance = i === 3 ? 5e-6 * value : 5e-6;
      close(actual[4 * index + i], value, name + ' ' + ['xx', 'xy', 'yy', 'gain'][i], tolerance);
    });
  });
});
