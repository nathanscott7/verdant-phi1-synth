/**
 * Shared DSP math utilities, lookup tables, and anti-aliasing primitives
 * for VERDANT Phi-1.
 */

export const TWO_PI = Math.PI * 2;

export function clamp(x, min, max) {
  return x < min ? min : (x > max ? max : x);
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function midiToFreq(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

/**
 * Fast smooth tanh approximation (Padé [3/2] / rational) accurate for audio nonlinearities,
 * bounded strictly in [-1, 1] with smooth C1 derivative everywhere.
 */
export function fastTanh(x) {
  if (x > 3.5) return 1.0;
  if (x < -3.5) return -1.0;
  const x2 = x * x;
  return x * (27 + x2) / (27 + 9 * x2);
}

/**
 * Soft asymmetric transistor/triode saturation curve (introduces warm 2nd + 3rd harmonics).
 */
export function analogClip(x, bias = 0.08) {
  const shifted = x + bias;
  return fastTanh(shifted) - fastTanh(bias);
}

/**
 * PolyBLEP residual for band-limited step discontinuities (sawtooth, pulse).
 * t: normalized phase in [0, 1), dt: phase increment per sample (freq / sampleRate).
 */
export function polyBlep(t, dt) {
  if (dt <= 0) return 0;
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1.0;
  }
  if (t > 1.0 - dt) {
    const u = (t - 1.0) / dt;
    return u * u + u + u + 1.0;
  }
  return 0.0;
}

/**
 * PolyBLAMP residual for band-limited slope discontinuities (triangle / hard-sync corners).
 */
export function polyBlamp(t, dt) {
  if (dt <= 0) return 0;
  if (t < dt) {
    const u = t / dt - 1.0;
    return -(dt / 3.0) * u * u * u;
  }
  if (t > 1.0 - dt) {
    const u = (t - 1.0) / dt + 1.0;
    return (dt / 3.0) * u * u * u;
  }
  return 0.0;
}

/**
 * Deterministic xorshift32 PRNG for reproducible analog noise / thermal drift / grain spray.
 */
export class FastRng {
  constructor(seed = 0x12345678) {
    this.state = seed >>> 0 || 0x9e3779b9;
  }
  nextUint() {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state;
  }
  nextFloat() {
    return (this.nextUint() >>> 8) / 16777216.0; // [0, 1)
  }
  nextBipolar() {
    return this.nextFloat() * 2.0 - 1.0; // [-1, 1)
  }
}

/**
 * 1-pole DC blocker (highpass ~7 Hz) to keep feedback loops & asymmetric nonlinearities centered.
 */
export class DcBlocker {
  constructor(sampleRate = 48000) {
    this.r = 1.0 - (2 * Math.PI * 7.0) / sampleRate;
    this.x1 = 0;
    this.y1 = 0;
  }
  reset() {
    this.x1 = 0;
    this.y1 = 0;
  }
  process(x) {
    const y = x - this.x1 + this.r * this.y1;
    this.x1 = x;
    this.y1 = y;
    return y;
  }
}

/**
 * Exponential/linear ADSR envelope with smooth retriggering & click-free release.
 */
export class AdsrEnvelope {
  constructor(sampleRate = 48000) {
    this.sr = sampleRate;
    this.state = 0; // 0=idle, 1=attack, 2=decay, 3=sustain, 4=release
    this.value = 0;
    this.attack = 0.01;
    this.decay = 0.25;
    this.sustain = 0.7;
    this.release = 0.4;
  }
  setParams(a, d, s, r) {
    this.attack = Math.max(0.001, a);
    this.decay = Math.max(0.002, d);
    this.sustain = clamp(s, 0.0, 1.0);
    this.release = Math.max(0.004, r);
  }
  gateOn() {
    this.state = 1;
  }
  gateOff() {
    if (this.state !== 0) {
      this.state = 4;
    }
  }
  reset() {
    this.state = 0;
    this.value = 0;
  }
  isActive() {
    return this.state !== 0;
  }
  process() {
    if (this.state === 0) return 0;
    if (this.state === 1) {
      // Analog RC-style curved attack targeting 1.2 so it reaches 1.0 briskly with exponential knee
      const coeff = 1.0 - Math.exp(-1.0 / (this.attack * this.sr * 0.55));
      this.value += (1.2 - this.value) * coeff;
      if (this.value >= 1.0) {
        this.value = 1.0;
        this.state = 2;
      }
    } else if (this.state === 2) {
      const coeff = 1.0 - Math.exp(-1.0 / (this.decay * this.sr * 0.35));
      this.value += (this.sustain - this.value) * coeff;
      if (Math.abs(this.value - this.sustain) < 0.0005) {
        this.value = this.sustain;
        this.state = 3;
      }
    } else if (this.state === 3) {
      this.value += (this.sustain - this.value) * 0.002;
    } else if (this.state === 4) {
      const coeff = 1.0 - Math.exp(-1.0 / (this.release * this.sr * 0.32));
      this.value += (0.0 - this.value) * coeff;
      if (this.value < 0.00015) {
        this.value = 0;
        this.state = 0;
      }
    }
    return this.value;
  }
}

/**
 * Cubic Hermite (Catmull-Rom) 4-point interpolation for pitch-shifted granular & delay lines.
 */
export function cubicHermite(ym1, y0, y1, y2, frac) {
  const c0 = y0;
  const c1 = 0.5 * (y1 - ym1);
  const c2 = ym1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
  const c3 = 0.5 * (y2 - ym1) + 1.5 * (y0 - y1);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}
