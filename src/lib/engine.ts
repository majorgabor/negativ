import type { DecodedImage, Params } from './types';

const VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  // Full-screen triangle.
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = vec2(p.x, 1.0 - p.y); // flip Y so texture row 0 is at the top
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec3 uFilmBase;
uniform vec3 uBlack;
uniform vec3 uWhite;
uniform vec3 uChannel;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemp;
uniform float uTint;
uniform vec3 uGamma;
uniform int uMode;        // 0 = positive, 1 = raw negative preview
uniform float uNegScale;  // display gain for negative preview
in vec2 vUv;
out vec4 fragColor;

vec3 linToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(0.0031308, c));
}

void main() {
  vec3 neg = texture(uTex, vUv).rgb;

  if (uMode == 1) {
    // Show the scanned negative roughly as-is (orange base and all).
    fragColor = vec4(linToSrgb(neg * uNegScale), 1.0);
    return;
  }

  // Transmittance relative to the film base: base areas -> 1, exposed -> small.
  vec3 t = clamp(neg / max(uFilmBase, vec3(1e-5)), 1e-4, 1.0);
  // Density: 0 at the base (darkest scene -> black), grows where film was exposed.
  vec3 dens = -log2(t);
  // Per-channel auto-levels (black -> 0, white -> 1): inverts + white-balances + exposes.
  vec3 pos = (dens - uBlack) / max(uWhite - uBlack, vec3(1e-4));

  pos *= uExposure; // 2^stops, computed on the CPU
  pos *= uChannel;  // manual per-channel gain (white balance / channel mixer)

  // White balance. Temp: warm (+) boosts R, cuts B. Tint: magenta (+) cuts G.
  pos.r *= (1.0 + 0.6 * uTemp + 0.25 * uTint);
  pos.b *= (1.0 - 0.6 * uTemp + 0.25 * uTint);
  pos.g *= (1.0 - 0.5 * uTint);

  // Film preset per-channel gamma.
  pos = pow(max(pos, 0.0), uGamma);

  // Contrast around mid grey.
  pos = (pos - 0.5) * (1.0 + uContrast) + 0.5;

  // Saturation.
  float l = dot(pos, vec3(0.2126, 0.7152, 0.0722));
  pos = mix(vec3(l), pos, uSaturation);

  fragColor = vec4(linToSrgb(pos), 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('Shader compile error: ' + log);
  }
  return sh;
}

type UniformMap = Record<string, WebGLUniformLocation | null>;

export class Engine {
  /** Off-DOM canvas holding the full-resolution corrected render. */
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private tex: WebGLTexture | null = null;
  private u: UniformMap = {};
  width = 0;
  height = 0;

  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = this.canvas.getContext('webgl2', {
      preserveDrawingBuffer: true, // so we can drawImage() the canvas afterwards
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Program link error: ' + gl.getProgramInfoLog(prog));
    }
    this.program = prog;
    gl.useProgram(prog);

    for (const name of [
      'uTex', 'uFilmBase', 'uBlack', 'uWhite', 'uChannel', 'uExposure', 'uContrast',
      'uSaturation', 'uTemp', 'uTint', 'uGamma', 'uMode', 'uNegScale',
    ]) {
      this.u[name] = gl.getUniformLocation(prog, name);
    }

    this.vao = gl.createVertexArray()!;
  }

  setImage(img: DecodedImage) {
    const gl = this.gl;
    this.width = img.width;
    this.height = img.height;
    this.canvas.width = img.width;
    this.canvas.height = img.height;

    if (this.tex) gl.deleteTexture(this.tex);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA16F, img.width, img.height, 0,
      gl.RGBA, gl.FLOAT, img.rgba,
    );
  }

  render(p: Params, mode: 0 | 1 = 0) {
    const gl = this.gl;
    if (!this.tex) return;
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(this.u.uTex, 0);

    gl.uniform3fv(this.u.uFilmBase, p.filmBase);
    gl.uniform3fv(this.u.uBlack, p.blackPoint);
    gl.uniform3fv(this.u.uWhite, p.whitePoint);
    gl.uniform3fv(this.u.uChannel, p.channelGain);
    gl.uniform3fv(this.u.uGamma, p.gamma);
    gl.uniform1f(this.u.uExposure, Math.pow(2, p.exposure)); // stops -> linear multiplier
    gl.uniform1f(this.u.uContrast, p.contrast);
    gl.uniform1f(this.u.uSaturation, p.saturation);
    gl.uniform1f(this.u.uTemp, p.temp);
    gl.uniform1f(this.u.uTint, p.tint);
    gl.uniform1i(this.u.uMode, mode);
    // Scale the negative preview so the film base sits near white.
    const negScale = 0.9 / Math.max(p.filmBase[0], p.filmBase[1], p.filmBase[2], 1e-4);
    gl.uniform1f(this.u.uNegScale, negScale);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
