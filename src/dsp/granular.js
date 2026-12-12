/**
 * High-Fidelity Stereo Micro-Sound Granular Synthesis Engine
 * - 2.5-second circular stereo capture ring buffer with Freeze lock
 * - Up to 32 simultaneous stereo micro-grains with Cubic Hermite pitch shifting
 * - 4 smooth window envelopes: Hann, Tukey (flat-top), Gaussian, Percussive Exp
 * - Musical pitch shimmer scales: Free, Octaves, Fifths, Lydian (Solarpunk shimmer!)
 * - Feedback re-injection & live grain snapshot telemetry for the Pollen Cloud visualizer
 */

import { clamp, fastTanh, cubicHermite, TWO_PI, FastRng } from './math.js';

const PITCH_SCALES = {
  free: null,
  octaves: [-12, 0, 0, 12, 12, 24],
  fifths: [-12, -5, 0, 0, 7, 12, 19],
  lydian: [0, 2, 4, 6, 7, 9, 11, 12, 14, 19],
};

export class GranularCloud {
  constructor(sampleRate = 48000, bufferSeconds = 2.5) {
    this.sr = sampleRate;
    this.bufLen = Math.floor(sampleRate * bufferSeconds);
    this.bufL = new Float32Array(this.bufLen);
    this.bufR = new Float32Array(this.bufLen);
    this.writePos = 0;

    this.maxGrains = 32;
    this.grains = Array.from({ length: this.maxGrains }, () => ({
      active: false,
      readPos: 0,
      speed: 1.0,
      age: 0,
      duration: 2400,
      panL: 0.707,
      panR: 0.707,
      gain: 1.0,
      normPos: 0, // [0..1] for visualizer
      pitchSemis: 0,
    }));

    this.rng = new FastRng(0x501A4);
    this.spawnAccumulator = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;
    // Downsampled waveform overview (128 bins) for live UI buffer display
    this.overviewBins = 128;
    this.overview = new Float32Array(this.overviewBins);
    this.overviewCounter = 0;
  }

  reset() {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writePos = 0;
    this.spawnAccumulator = 0;
    this.lastOutL = this.lastOutR = 0;
    this.overview.fill(0);
    for (let i = 0; i < this.maxGrains; i++) {
      this.grains[i].active = false;
    }
  }

  _evalWindow(phase, type) {
    // phase in [0, 1]
    if (type === 'tukey') {
      if (phase < 0.2) return 0.5 * (1.0 - Math.cos(Math.PI * phase / 0.2));
      if (phase > 0.8) return 0.5 * (1.0 - Math.cos(Math.PI * (1.0 - phase) / 0.2));
      return 1.0;
    } else if (type === 'gauss') {
      const d = (phase - 0.5) * 2.5;
      return Math.exp(-d * d);
    } else if (type === 'perc') {
      if (phase < 0.08) return phase / 0.08;
      return Math.exp(-(phase - 0.08) * 4.5);
    }
    // Default: Hann window (zero click, constant overlap-add)
    return 0.5 * (1.0 - Math.cos(TWO_PI * phase));
  }

  _spawnGrain(p) {
    // Find an inactive slot
    let slot = null;
    for (let i = 0; i < this.maxGrains; i++) {
      if (!this.grains[i].active) {
        slot = this.grains[i];
        break;
      }
    }
    if (!slot) return;

    const sizeMs = clamp(p.granSize ?? 110, 14, 380);
    const durSamples = Math.max(256, Math.floor((sizeMs / 1000) * this.sr));
    const position = clamp(p.granPos ?? 0.25, 0.02, 0.96);
    const spray = clamp(p.granSpray ?? 0.22, 0.0, 0.9);
    const basePitchSemis = clamp(p.granPitch ?? 0, -24, 24);
    const shimmer = clamp(p.granShimmer ?? 0.25, 0.0, 1.0);
    const scaleName = p.granScale || 'lydian';
    const spread = clamp(p.granSpread ?? 0.65, 0.0, 1.0);

    // Choose grain pitch (basePitch + optional musical shimmer interval!)
    let semis = basePitchSemis;
    const scale = PITCH_SCALES[scaleName];
    if (shimmer > 0.02 && this.rng.nextFloat() < shimmer) {
      if (scale) {
        const pick = scale[Math.floor(this.rng.nextFloat() * scale.length)];
        semis += pick;
      } else {
        semis += this.rng.nextBipolar() * 12.0 * shimmer;
      }
    } else {
      // Micro-detune for lush organic choral texture
      semis += this.rng.nextBipolar() * 0.14;
    }

    const speed = Math.pow(2, clamp(semis, -24, 28) / 12.0);
    // Optional reverse grains when spray is high (adds dreamy micro-sound magic)
    const reverse = (spray > 0.55 && this.rng.nextFloat() < (spray - 0.55) * 0.65) ? -1.0 : 1.0;

    // Calculate starting read index behind writePos (keep safe margin so pitch-up grains don't cross write head)
    const maxOffset = this.bufLen - Math.ceil(durSamples * Math.max(1.0, speed)) - 64;
    const safeOffset = Math.max(128, maxOffset);
    const jitter = this.rng.nextBipolar() * spray * 0.45;
    const normOffset = clamp(position + jitter, 0.02, 0.96);
    const offsetSamples = Math.floor(normOffset * safeOffset);

    let startIdx = this.writePos - offsetSamples;
    while (startIdx < 0) startIdx += this.bufLen;
    startIdx %= this.bufLen;

    // Equal-power stereo panning
    const pan = this.rng.nextBipolar() * spread; // [-1, 1]
    const angle = (pan * 0.5 + 0.5) * (Math.PI * 0.5);

    slot.active = true;
    slot.readPos = startIdx;
    slot.speed = speed * reverse;
    slot.age = 0;
    slot.duration = durSamples;
    slot.panL = Math.cos(angle);
    slot.panR = Math.sin(angle);
    slot.gain = 0.62;
    slot.normPos = startIdx / this.bufLen;
    slot.pitchSemis = semis;
  }

  _readHermite(buf, pos) {
    const len = this.bufLen;
    let i0 = Math.floor(pos);
    const frac = pos - i0;
    i0 = ((i0 % len) + len) % len;
    const im1 = (i0 - 1 + len) % len;
    const i1 = (i0 + 1) % len;
    const i2 = (i0 + 2) % len;
    return cubicHermite(buf[im1], buf[i0], buf[i1], buf[i2], frac);
  }

  /**
   * Process 1 stereo sample through the Granular Cloud.
   * Returns [wetL, wetR] (also keeps lastOutL/R for feedback & crossover re-injection).
   */
  process(inL, inR, p, outPair) {
    const mix = clamp(p.granMix ?? 0.35, 0.0, 1.0);
    const freeze = !!p.granFreeze;
    const density = clamp(p.granDensity ?? 16, 1.0, 48.0); // grains per second
    const feedback = clamp(p.granFeedback ?? 0.25, 0.0, 0.82);
    const winType = p.granWindow || 'hann';

    // 1) Write input + shimmer feedback into ring buffer (unless Frozen!)
    if (!freeze) {
      const fbL = fastTanh(inL + this.lastOutL * feedback * 0.65);
      const fbR = fastTanh(inR + this.lastOutR * feedback * 0.65);
      this.bufL[this.writePos] = fbL;
      this.bufR[this.writePos] = fbR;

      // Update downsampled waveform overview peak for UI visualization
      const bin = Math.floor((this.writePos / this.bufLen) * this.overviewBins) % this.overviewBins;
      const absMag = Math.max(Math.abs(fbL), Math.abs(fbR));
      this.overview[bin] = this.overview[bin] * 0.92 + absMag * 0.08;

      this.writePos = (this.writePos + 1) % this.bufLen;
    }

    // 2) Spawn micro-grains at density rate
    if (mix > 0.002) {
      this.spawnAccumulator += density / this.sr;
      if (this.spawnAccumulator >= 1.0) {
        this.spawnAccumulator -= 1.0;
        // Slight organic timing jitter (avoids mechanical comb-filter periodicity)
        this.spawnAccumulator -= this.rng.nextFloat() * 0.28;
        this._spawnGrain(p);
      }
    }

    // 3) Sum active grains with smooth windowing & cubic Hermite interpolation
    let sumL = 0;
    let sumR = 0;
    let activeCount = 0;

    for (let i = 0; i < this.maxGrains; i++) {
      const g = this.grains[i];
      if (!g.active) continue;
      activeCount++;

      const phase = g.age / g.duration;
      const win = this._evalWindow(phase, winType);

      const sL = this._readHermite(this.bufL, g.readPos);
      const sR = this._readHermite(this.bufR, g.readPos);
      const monoOrStereoL = (sL * 0.7 + sR * 0.3) * g.panL;
      const monoOrStereoR = (sR * 0.7 + sL * 0.3) * g.panR;

      sumL += monoOrStereoL * win * g.gain;
      sumR += monoOrStereoR * win * g.gain;

      g.readPos += g.speed;
      if (g.readPos < 0) g.readPos += this.bufLen;
      else if (g.readPos >= this.bufLen) g.readPos -= this.bufLen;
      g.normPos = g.readPos / this.bufLen;

      g.age++;
      if (g.age >= g.duration) {
        g.active = false;
      }
    }

    // Density-adaptive gain normalization keeps loud clouds clean without pumping
    const normScale = 1.0 / Math.sqrt(Math.max(1.0, activeCount * 0.42));
    const wetL = fastTanh(sumL * normScale);
    const wetR = fastTanh(sumR * normScale);

    this.lastOutL = wetL;
    this.lastOutR = wetR;

    outPair[0] = wetL;
    outPair[1] = wetR;
  }

  /**
   * Capture lightweight snapshot of buffer waveform & active grains for the Solarpunk visualizer.
   */
  getTelemetry() {
    const activeGrains = [];
    for (let i = 0; i < this.maxGrains; i++) {
      const g = this.grains[i];
      if (g.active) {
        activeGrains.push({
          pos: g.normPos,
          age: g.age / g.duration,
          pitch: g.pitchSemis,
          pan: g.panR - g.panL,
        });
      }
    }
    return {
      writeNorm: this.writePos / this.bufLen,
      overview: Array.from(this.overview),
      grains: activeGrains,
    };
  }
}
