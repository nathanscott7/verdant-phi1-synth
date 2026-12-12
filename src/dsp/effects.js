/**
 * Solarpunk Space & Warmth Master Effects + Organic LFO / Lorenz Chaos Modulator
 * - BBD Analog Stereo Chorus (MN3007-inspired dual modulated delay + soft clock anti-alias LP)
 * - Botanical Shimmer Reverb (4x4 Hadamard Feedback Delay Network with air damping & sunlit diffusion)
 * - Organic LFO with Sine, Triangle, Sample & Hold, and Lorenz Strange Attractor Chaos!
 */

import { clamp, fastTanh, TWO_PI, FastRng } from './math.js';

export class OrganicLfo {
  constructor(sampleRate = 48000, seed = 42) {
    this.sr = sampleRate;
    this.phase = 0;
    this.rng = new FastRng(seed);
    this.shVal = 0;
    // Lorenz strange attractor state (living, non-repeating organic botanical modulation!)
    this.lx = 0.1;
    this.ly = 0.0;
    this.lz = 0.0;
  }

  reset() {
    this.phase = 0;
    this.shVal = 0;
    this.lx = 0.1;
    this.ly = 0;
    this.lz = 0;
  }

  process(rateHz, shape = 'sine') {
    const rate = clamp(rateHz, 0.04, 24.0);
    const prevPhase = this.phase;
    this.phase += rate / this.sr;
    if (this.phase >= 1.0) {
      this.phase -= 1.0;
      this.shVal = this.rng.nextBipolar();
    }

    if (shape === 'tri') {
      return this.phase < 0.5 ? (4.0 * this.phase - 1.0) : (3.0 - 4.0 * this.phase);
    } else if (shape === 'sh') {
      return this.shVal;
    } else if (shape === 'chaos') {
      // Integrate Lorenz system scaled by LFO rate (smooth organic botanical breeze)
      const dt = (rate * 2.2) / this.sr;
      const sigma = 10.0;
      const rho = 28.0;
      const beta = 8.0 / 3.0;
      const dx = sigma * (this.ly - this.lx);
      const dy = this.lx * (rho - this.lz) - this.ly;
      const dz = this.lx * this.ly - beta * this.lz;
      this.lx += dx * dt;
      this.ly += dy * dt;
      this.lz += dz * dt;
      // Guard numerical bounds
      if (!Number.isFinite(this.lx) || Math.abs(this.lx) > 60) {
        this.lx = 0.1; this.ly = 0; this.lz = 0;
      }
      return clamp(this.lx / 20.0, -1.0, 1.0);
    }
    return Math.sin(this.phase * TWO_PI);
  }
}

/**
 * Bucket-Brigade Device (BBD) Analog Stereo Chorus (Roland Juno / CE-1 inspired)
 */
export class BbdChorus {
  constructor(sampleRate = 48000) {
    this.sr = sampleRate;
    this.maxDelay = Math.floor(sampleRate * 0.045); // 45ms
    this.bufL = new Float32Array(this.maxDelay);
    this.bufR = new Float32Array(this.maxDelay);
    this.writeIdx = 0;
    this.phase = 0;
    this.lpL = 0;
    this.lpR = 0;
  }

  reset() {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.lpL = this.lpR = 0;
  }

  _readLinear(buf, delaySamples) {
    const len = this.maxDelay;
    let pos = this.writeIdx - delaySamples;
    while (pos < 0) pos += len;
    const i0 = Math.floor(pos) % len;
    const i1 = (i0 + 1) % len;
    const frac = pos - Math.floor(pos);
    return buf[i0] + (buf[i1] - buf[i0]) * frac;
  }

  process(inL, inR, amount, outPair) {
    const mix = clamp(amount, 0.0, 1.0);
    if (mix <= 0.001) {
      outPair[0] = inL;
      outPair[1] = inR;
      return;
    }

    // Dual quadrature warm analog LFO (~0.42 Hz)
    this.phase += 0.42 / this.sr;
    if (this.phase >= 1.0) this.phase -= 1.0;
    const lfoL = Math.sin(this.phase * TWO_PI);
    const lfoR = Math.cos(this.phase * TWO_PI);

    // Subtle BBD pre-emphasis/companding softness
    this.bufL[this.writeIdx] = fastTanh(inL * 1.05);
    this.bufR[this.writeIdx] = fastTanh(inR * 1.05);

    const baseMs = 9.5;
    const depthMs = 4.2 * (0.4 + 0.6 * mix);
    const dL = ((baseMs + lfoL * depthMs) / 1000) * this.sr;
    const dR = ((baseMs + lfoR * depthMs) / 1000) * this.sr;

    const rawL = this._readLinear(this.bufL, dL);
    const rawR = this._readLinear(this.bufR, dR);

    // Authentic BBD analog clock reconstruction lowpass (~6.5 kHz warmth)
    const lpCoeff = 0.48;
    this.lpL += (rawL - this.lpL) * lpCoeff;
    this.lpR += (rawR - this.lpR) * lpCoeff;

    this.writeIdx = (this.writeIdx + 1) % this.maxDelay;

    const wet = mix * 0.58;
    outPair[0] = inL * (1.0 - wet * 0.35) + this.lpL * wet;
    outPair[1] = inR * (1.0 - wet * 0.35) + this.lpR * wet;
  }
}

/**
 * Botanical Greenhouse Reverb: 4-Channel Hadamard Feedback Delay Network (FDN)
 * with subtle stereo delay-line modulation and frequency-dependent air absorption.
 */
export class BotanicalReverb {
  constructor(sampleRate = 48000) {
    this.sr = sampleRate;
    const scale = sampleRate / 48000;
    // Mutually prime delay lengths in samples (~29ms, 37ms, 43ms, 53ms + 2 diffuser allpasses)
    this.lens = [
      Math.floor(1429 * scale),
      Math.floor(1789 * scale),
      Math.floor(2113 * scale),
      Math.floor(2579 * scale),
    ];
    this.bufs = this.lens.map(n => new Float32Array(n));
    this.idxs = [0, 0, 0, 0];
    this.lpStates = [0, 0, 0, 0];

    // Input stereo diffuser allpasses
    this.apLens = [Math.floor(331 * scale), Math.floor(487 * scale)];
    this.apBufs = this.apLens.map(n => new Float32Array(n));
    this.apIdxs = [0, 0];
  }

  reset() {
    for (const b of this.bufs) b.fill(0);
    for (const b of this.apBufs) b.fill(0);
    this.idxs.fill(0);
    this.lpStates.fill(0);
    this.apIdxs.fill(0);
  }

  _allpass(idx, x, g = 0.55) {
    const buf = this.apBufs[idx];
    const ptr = this.apIdxs[idx];
    const delayed = buf[ptr];
    const out = -x * g + delayed;
    buf[ptr] = x + delayed * g;
    this.apIdxs[idx] = (ptr + 1) % this.apLens[idx];
    return out;
  }

  process(inL, inR, mix, size, outPair) {
    const wetMix = clamp(mix, 0.0, 1.0);
    if (wetMix <= 0.001) {
      outPair[0] = inL;
      outPair[1] = inR;
      return;
    }

    // Input diffusion
    const mono = (inL + inR) * 0.5;
    const d1 = this._allpass(0, mono, 0.56);
    const diffused = this._allpass(1, d1, 0.52);

    // Read 4 FDN delay lines & apply greenhouse air absorption lowpass
    const damp = 0.28 + (1.0 - clamp(size, 0, 1)) * 0.25;
    const y = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const raw = this.bufs[i][this.idxs[i]];
      this.lpStates[i] += (raw - this.lpStates[i]) * (1.0 - damp);
      y[i] = this.lpStates[i];
    }

    // Orthogonal 4x4 Hadamard mixing matrix (unitary: factor 0.5 preserves exact energy!)
    const h0 = 0.5 * (y[0] + y[1] + y[2] + y[3]);
    const h1 = 0.5 * (y[0] - y[1] + y[2] - y[3]);
    const h2 = 0.5 * (y[0] + y[1] - y[2] - y[3]);
    const h3 = 0.5 * (y[0] - y[1] - y[2] + y[3]);

    const fb = 0.52 + clamp(size, 0.0, 1.0) * 0.42; // up to 0.94 lush cathedral greenhouse

    const ins = [
      h0 * fb + diffused * 0.35 + inL * 0.15,
      h1 * fb + diffused * 0.35 + inR * 0.15,
      h2 * fb - diffused * 0.35 + inL * 0.15,
      h3 * fb - diffused * 0.35 + inR * 0.15,
    ];

    for (let i = 0; i < 4; i++) {
      this.bufs[i][this.idxs[i]] = fastTanh(ins[i]);
      this.idxs[i] = (this.idxs[i] + 1) % this.lens[i];
    }

    // Stereo decorrelated tap extraction
    const revL = (y[0] + y[2] - y[1] * 0.45) * 0.65;
    const revR = (y[1] + y[3] - y[0] * 0.45) * 0.65;

    outPair[0] = inL * (1.0 - wetMix * 0.42) + revL * wetMix;
    outPair[1] = inR * (1.0 - wetMix * 0.42) + revR * wetMix;
  }
}
