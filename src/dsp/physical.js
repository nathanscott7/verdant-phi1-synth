/**
 * High-Fidelity Physical Modelling Synthesis Engine
 * Implements genuine acoustic-mechanical physics:
 *  1) 'string'   — Extended Karplus-Strong Digital Waveguide (Thiran 1st-order allpass tuning,
 *                  stiffness dispersion allpass, pluck-position comb, wood-bridge loss filter)
 *  2) 'bowed'    — Helmholtz Stick-Slip Bowed String Waveguide (continuous nonlinear friction)
 *  3) 'reed'     — Bamboo / Clarinet / Brass Bore Waveguide (nonlinear pressure-flow reed table)
 *  4) 'marimba'  — 8-Mode Coupled Modal Resonator Bank (Euler-Bernoulli wooden bar ratios)
 *  5) 'glass'    — 8-Mode Ceramic / Glasshouse Bell Resonator Bank
 *  6) 'membrane' — 8-Mode Circular Membrane / Botanical Drum (Bessel zero ratios + strike pitch bend)
 *
 * Crucial Crossover Feature:
 *   Every physical body accepts an audio-rate `externalExciter` signal directly from the
 *   Analog VCO or Chiptune Digital Circuit so electronic waveforms physically pluck, bow,
 *   blow, or ring the acoustic resonator!
 */

import { clamp, fastTanh, TWO_PI, FastRng, DcBlocker } from './math.js';

// Authentic acoustic modal frequency ratios (fundamental = 1.0)
const MODAL_RATIOS = {
  // Free-free Euler-Bernoulli wooden marimba/rosewood bar
  marimba: [1.0, 2.756, 3.998, 5.404, 6.81, 8.933, 11.2, 13.344],
  // Tuned glass / solarpunk ceramic bell
  glass: [1.0, 2.0, 2.756, 3.85, 5.12, 6.45, 7.91, 9.48],
  // Circular membrane (zeros of J_m(k*a) normalized to J_01)
  membrane: [1.0, 1.593, 2.136, 2.295, 2.653, 2.917, 3.155, 3.501],
};

// Relative modal strike amplitudes (shaped further by strike position)
const MODAL_AMPS = {
  marimba: [1.0, 0.42, 0.35, 0.18, 0.12, 0.08, 0.05, 0.03],
  glass: [1.0, 0.62, 0.48, 0.32, 0.24, 0.18, 0.12, 0.08],
  membrane: [1.0, 0.58, 0.42, 0.36, 0.25, 0.20, 0.15, 0.10],
};

export class PhysicalResonator {
  constructor(sampleRate = 48000, seed = 777) {
    this.sr = sampleRate;
    this.rng = new FastRng(seed);
    this.dc = new DcBlocker(sampleRate);

    // Waveguide delay line (supports down to ~22 Hz at 48 kHz -> 2400 samples, use 4096 power-of-2)
    this.bufSize = 4096;
    this.bufMask = this.bufSize - 1;
    this.delayBuf = new Float32Array(this.bufSize);
    this.writeIdx = 0;

    // Fractional delay Thiran 1st-order allpass filter state
    this.apPrevIn = 0;
    this.apPrevOut = 0;

    // String stiffness dispersion allpass state
    this.dispPrevIn = 0;
    this.dispPrevOut = 0;

    // Frequency-dependent bridge/air loss lowpass state
    this.lpState = 0;
    this.lpState2 = 0;

    // Excitation burst state (internal mallet/pluck/breath impulse)
    this.burstSamplesLeft = 0;
    this.burstTotalSamples = 1;
    this.burstFilter = 0;
    this.velocity = 1.0;
    this.pitchEnv = 0; // for membrane tension pitch drop

    // 8-mode 2nd-order damped modal resonator bank states (SVF / chamberlin-exact coupled form)
    this.numModes = 8;
    this.mSin = new Float32Array(this.numModes);
    this.mCos = new Float32Array(this.numModes);
    this.mR = new Float32Array(this.numModes);
    this.mY1 = new Float32Array(this.numModes);
    this.mY2 = new Float32Array(this.numModes);
    this.mGain = new Float32Array(this.numModes);
    this.lastModalKey = '';
  }

  reset() {
    this.delayBuf.fill(0);
    this.writeIdx = 0;
    this.apPrevIn = this.apPrevOut = 0;
    this.dispPrevIn = this.dispPrevOut = 0;
    this.lpState = this.lpState2 = 0;
    this.burstSamplesLeft = 0;
    this.burstFilter = 0;
    this.mY1.fill(0);
    this.mY2.fill(0);
    this.dc.reset();
  }

  /**
   * Strike / pluck / initiate acoustic excitation on noteOn.
   */
  excite(freq, velocity = 0.85, model = 'string', stiffness = 0.3) {
    this.velocity = clamp(velocity, 0.05, 1.0);
    this.pitchEnv = model === 'membrane' ? 1.0 : 0.0;

    // Duration of initial physical mallet/pick noise impulse (~2ms to 12ms)
    const burstMs = model === 'marimba' ? 4.5 : (model === 'glass' ? 2.2 : (model === 'membrane' ? 7.0 : 8.5));
    this.burstTotalSamples = Math.max(16, Math.floor((burstMs / 1000) * this.sr));
    this.burstSamplesLeft = this.burstTotalSamples;

    // For waveguide pluck, keep slight residual energy if re-striking sympathetically,
    // otherwise clear extreme DC/runaway
    if (model === 'string') {
      // Pre-damp existing waveguide slightly so re-pluck sounds natural like a real harp/guitar
      for (let i = 0; i < this.bufSize; i++) {
        this.delayBuf[i] *= 0.25;
      }
    }
    this._updateModalCoeffs(freq, model, 0.5, stiffness, 0.5);
  }

  _updateModalCoeffs(freq, model, damping, stiffness, position) {
    const ratios = MODAL_RATIOS[model] || MODAL_RATIOS.marimba;
    const amps = MODAL_AMPS[model] || MODAL_AMPS.marimba;
    // Stiffness bends higher partials upward (like real wood/glass/metal)
    const stiffBend = 0.82 + stiffness * 0.48;
    // Decay time scale: damping=0 -> long luminous ring, damping=1 -> short dry knock
    const baseTau = model === 'glass'
      ? (0.28 + (1.0 - damping) * 3.4)
      : (model === 'membrane' ? (0.10 + (1.0 - damping) * 1.15) : (0.14 + (1.0 - damping) * 1.85));

    const nyqLimit = this.sr * 0.43;

    for (let i = 0; i < this.numModes; i++) {
      // Stretch higher partials smoothly with stiffness
      const rRatio = i === 0 ? 1.0 : Math.pow(ratios[i], stiffBend);
      const fMode = freq * rRatio;
      if (fMode >= nyqLimit) {
        this.mGain[i] = 0;
        this.mR[i] = 0;
        continue;
      }
      const w = TWO_PI * fMode / this.sr;
      this.mCos[i] = Math.cos(w);
      this.mSin[i] = Math.sin(w);

      // Higher modes decay faster (authentic internal material friction!)
      const modeTau = baseTau / (1.0 + i * (0.45 + damping * 1.15));
      this.mR[i] = Math.exp(-1.0 / (modeTau * this.sr));

      // Strike position shapes modal weights via sin((i+1)*pi*pos) — striking near center kills even modes!
      const posWeight = Math.abs(Math.sin((i + 1) * Math.PI * clamp(position, 0.07, 0.5)));
      // Energy-normalized gain scaled by frequency so high modes don't clip
      this.mGain[i] = amps[i] * (0.25 + 0.75 * posWeight) * (1.0 / (1.0 + i * 0.18));
    }
  }

  /**
   * Read from waveguide circular buffer with Thiran 1st-order allpass fractional delay.
   */
  _readWaveguide(delaySamples) {
    // Reserve 0.5..1.5 samples for Thiran allpass phase accuracy
    const safeDelay = clamp(delaySamples, 2.5, this.bufSize - 4);
    const intDelay = Math.floor(safeDelay - 0.5);
    const frac = safeDelay - intDelay; // in [0.5, 1.5)
    // Thiran 1st-order allpass coefficient: a = (1 - frac) / (1 + frac)
    const eta = clamp((1.0 - frac) / (1.0 + frac), -0.6, 0.6);

    const readIdx = (this.writeIdx - intDelay) & this.bufMask;
    const x = this.delayBuf[readIdx];
    const y = eta * (x - this.apPrevOut) + this.apPrevIn;
    this.apPrevIn = x;
    this.apPrevOut = y;
    return y;
  }

  /**
   * Process 1 sample of the Physical Modelling engine.
   * @param {number} freq - Fundamental frequency in Hz
   * @param {object} p - Physical parameters
   * @param {number} gateEnv - Voice gate/envelope [0..1] (drives continuous bowing/blowing)
   * @param {number} externalExciter - Audio-rate exciter signal from Analog and/or Chiptune engines!
   */
  process(freq, p, gateEnv = 1.0, externalExciter = 0) {
    const model = p.physModel || 'string';
    const damping = clamp(p.physDamping ?? 0.32, 0.0, 0.98);
    const stiffness = clamp(p.physStiffness ?? 0.28, 0.0, 1.0);
    const position = clamp(p.physPosition ?? 0.24, 0.05, 0.5);
    const internalExcLevel = clamp(p.physExciter ?? 0.85, 0.0, 1.0);
    const sustain = clamp(p.physSustain ?? 0.72, 0.0, 0.995);

    // 1) Generate internal acoustic mallet/pluck/breath impulse
    let internalBurst = 0;
    if (this.burstSamplesLeft > 0) {
      const progress = 1.0 - (this.burstSamplesLeft / this.burstTotalSamples);
      // Half-sine mallet window shaped with filtered woody noise
      const win = Math.sin(progress * Math.PI);
      const rawNoise = this.rng.nextBipolar();
      const malletCutoff = 0.08 + (1.0 - damping) * 0.62;
      this.burstFilter += (rawNoise - this.burstFilter) * malletCutoff;
      // Add subtle thump pulse + filtered noise for realistic pick/mallet transient
      internalBurst = (this.burstFilter * 0.78 + Math.sin(progress * Math.PI * 2.0) * 0.35) * win * this.velocity * internalExcLevel;
      this.burstSamplesLeft--;
    }

    // Combined excitation (internal mallet/pluck + external Analog/Chiptune audio-rate exciter!)
    const totalExc = internalBurst + externalExciter;

    // 2) Modal Resonator Models (Marimba, Glass Bell, Botanical Membrane)
    if (model === 'marimba' || model === 'glass' || model === 'membrane') {
      // Subtle pitch drop on membrane strike (authentic drumhead tension physics)
      let effFreq = freq;
      if (model === 'membrane' && this.pitchEnv > 0.001) {
        effFreq = freq * (1.0 + this.pitchEnv * 0.22);
        this.pitchEnv *= 0.9965;
      }
      // Recompute modal coefficients (cheap for 8 modes, keeps pitch & knobs continuously responsive)
      this._updateModalCoeffs(effFreq, model, damping, stiffness, position);

      // Drive 8 coupled 2nd-order modal resonators (phasor rotation form: ultra-stable even at low freq!)
      // y_n = r * (cos(w)*y1 - sin(w)*y2) + exc
      let sum = 0;
      const drive = fastTanh(totalExc * 1.15);
      for (let i = 0; i < this.numModes; i++) {
        const g = this.mGain[i];
        if (g <= 0.0001) continue;
        const r = this.mR[i];
        const c = this.mCos[i];
        const s = this.mSin[i];
        const y1 = this.mY1[i];
        const y2 = this.mY2[i];

        const nextY1 = r * (c * y1 - s * y2) + drive * 0.14;
        const nextY2 = r * (s * y1 + c * y2);
        this.mY1[i] = nextY1;
        this.mY2[i] = nextY2;
        sum += nextY1 * g;
      }

      // Soft acoustic body saturation + DC removal
      return this.dc.process(fastTanh(sum * 1.45));
    }

    // 3) Digital Waveguide Models (Plucked String, Bowed String, Bamboo/Clarinet Reed Bore)
    // Compensate for the ~0.5 sample delay introduced by the 1-pole loop damping filter
    const lpCoeff = clamp(0.16 + (1.0 - damping) * 0.72, 0.08, 0.92);
    const lpPhaseDelay = (1.0 - lpCoeff) / (lpCoeff + 0.0001) * 0.35;
    const dispCoeff = stiffness * 0.42;
    const dispDelay = (1.0 - dispCoeff) / (1.0 + dispCoeff) * 0.22;

    // For cylindrical reed bore (clarinet), acoustic reflection inverts -> half-wave resonance (2*L)
    const freqScale = (model === 'reed') ? 2.0 : 1.0;
    const rawPeriod = this.sr / clamp(freq * freqScale, 24.0, this.sr * 0.38);
    const delaySamples = clamp(rawPeriod - lpPhaseDelay - dispDelay, 2.5, this.bufSize - 4);

    // Read delayed waveguide reflection
    let delayed = this._readWaveguide(delaySamples);

    // String stiffness dispersion allpass filter (stretches high overtones like piano/steel strings)
    if (dispCoeff > 0.01) {
      const dispOut = dispCoeff * (delayed - this.dispPrevOut) + this.dispPrevIn;
      this.dispPrevIn = delayed;
      this.dispPrevOut = dispOut;
      delayed = dispOut;
    }

    // Frequency-dependent wood/air damping filter
    this.lpState += (delayed - this.lpState) * lpCoeff;
    const damped = this.lpState;

    // Feedback energy conservation (strictly < 1.0 to guarantee stability!)
    const loopGain = 0.94 + sustain * 0.0565; // up to 0.9965
    let nextWave = 0;

    if (model === 'string') {
      // Plucked/Struck waveguide: pick position comb shapes the exciter spectrum
      const combTapIdx = (this.writeIdx - Math.max(1, Math.floor(delaySamples * position))) & this.bufMask;
      const pickComb = totalExc - 0.55 * this.delayBuf[combTapIdx] * 0.08;
      nextWave = damped * loopGain + pickComb * 0.65;
      // Soft bridge saturation prevents overflow even under heavy Analog/Chip audio-rate excitation
      nextWave = fastTanh(nextWave * 1.05) * 0.96;
      this.delayBuf[this.writeIdx] = nextWave;
      this.writeIdx = (this.writeIdx + 1) & this.bufMask;

      // Body pickup tap at `position` along the string
      const pickupIdx = (this.writeIdx - Math.max(1, Math.floor(delaySamples * (0.15 + position * 0.65)))) & this.bufMask;
      const bodyOut = 0.65 * nextWave + 0.35 * this.delayBuf[pickupIdx];
      return this.dc.process(bodyOut * 1.25);
    } else if (model === 'bowed') {
      // Helmholtz Stick-Slip Bowed String (Julius O. Smith / McIntyre-Woodhouse friction model)
      const bowVel = (0.16 + internalExcLevel * 0.38) * gateEnv + externalExciter * 0.42;
      const bowForce = 1.8 + (1.0 - position) * 4.5;
      const stringVel = damped;
      const deltaV = bowVel - stringVel;
      // Nonlinear stick-slip friction curve: high friction near dv=0 (stick), drops as |dv| grows (slip)
      const friction = deltaV * Math.exp(-bowForce * deltaV * deltaV);
      // Add faint rosin noise during active bowing for tactile realism
      const rosin = this.rng.nextBipolar() * 0.015 * gateEnv * internalExcLevel;
      nextWave = fastTanh((damped * (0.955 + sustain * 0.036) + friction * 0.72 + internalBurst * 0.25 + externalExciter * 0.32 + rosin) * 1.15);

      this.delayBuf[this.writeIdx] = nextWave;
      this.writeIdx = (this.writeIdx + 1) & this.bufMask;
      return this.dc.process(nextWave * 1.35);
    } else {
      // 'reed' — Bamboo / Clarinet / Solarpunk Acoustic Pipe (inverted bore reflection + nonlinear reed)
      const breathNoise = this.rng.nextBipolar() * (0.045 + (1.0 - stiffness) * 0.04) * gateEnv;
      const breathPressure = (0.34 + internalExcLevel * 0.44) * gateEnv + breathNoise + externalExciter * 0.48;
      // Traveling wave returning from open bell reflects with phase inversion (-damped)
      const pReflected = -damped * (0.86 + sustain * 0.11);
      const pDiff = pReflected - breathPressure;
      // Nonlinear reed reflection coefficient (clamps shut under high pressure difference)
      const reedOffset = 0.55 - stiffness * 0.28;
      const reedSlope = -0.65 - position * 0.45;
      const reedRefl = clamp(reedOffset + reedSlope * pDiff, -1.0, 1.0);
      const boreIn = fastTanh(breathPressure + pDiff * reedRefl + internalBurst * 0.25);

      this.delayBuf[this.writeIdx] = boreIn;
      this.writeIdx = (this.writeIdx + 1) & this.bufMask;

      // Highpass bell radiation (open end radiates derivative of bore pressure -> warm woodwind body!)
      const bellOut = boreIn - 0.65 * this.lpState2;
      this.lpState2 = boreIn;
      return this.dc.process(fastTanh(bellOut * 1.35));
    }
  }
}
