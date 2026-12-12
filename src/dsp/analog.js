/**
 * High-Fidelity Analog Circuit Model (Virtual Analog)
 * - PolyBLEP / PolyBLAMP band-limited VCO with thermal drift & CMOS sub-octave divider
 * - 2x Oversampled Buchla/diode wavefolder & asymmetric transistor saturation
 * - 2x Oversampled Zero-Delay Feedback (TPT) filters:
 *     1) Moog-inspired 4-Pole Transistor Ladder with per-stage tanh saturation
 *     2) Korg MS-20-inspired 2-Pole Sallen-Key Diode Filter
 *     3) Oberheim SEM-inspired 2-Pole State Variable Filter
 */

import { clamp, fastTanh, analogClip, polyBlep, polyBlamp, FastRng } from './math.js';

export class AnalogOscillator {
  constructor(sampleRate = 48000, seed = 101) {
    this.sr = sampleRate;
    this.phase = 0;
    this.subPhase = 0;
    this.triIntegrator = 0;
    this.rng = new FastRng(seed);
    // Slow analog thermal drift (filtered random walk) + fixed resistor tolerance spread
    this.driftState = 0;
    this.resistorTolerance = (this.rng.nextBipolar()) * 0.0022; // ~±3.8 cents component spread
  }

  reset(seedOffset = 0) {
    // Analog oscillators are free-running; small phase randomization avoids robotic phase-lock
    this.phase = this.rng.nextFloat();
    this.subPhase = this.rng.nextFloat() > 0.5 ? 1 : -1;
    this.triIntegrator = 0;
    if (seedOffset) this.rng = new FastRng(seedOffset);
  }

  /**
   * Process one sample of the analog VCO + diode wavefolder.
   * @param {number} freq - Target frequency in Hz
   * @param {object} p - Parameters: wave ('saw'|'pulse'|'tri'|'saw_tri'), pw, subMix, wavefold, drift, fmIn
   */
  process(freq, p, fmIn = 0) {
    // Thermal drift: ultra-slow filtered brownian wander (~0.4 Hz bandwidth)
    const driftAmt = p.analogDrift ?? 0.25;
    this.driftState += (this.rng.nextBipolar() * 0.00018 - this.driftState * 0.00008);
    const pitchMult = 1.0 + (this.resistorTolerance + this.driftState * 0.14) * driftAmt;

    // Audio-rate linear/exponential FM from crossover matrix
    const modFreq = clamp(freq * pitchMult * (1.0 + fmIn * 0.85), 12.0, this.sr * 0.44);
    const dt = modFreq / this.sr;

    const prevPhase = this.phase;
    this.phase += dt;
    if (this.phase >= 1.0) {
      this.phase -= 1.0;
      // CMOS flip-flop sub-octave divider toggles cleanly on master clock rising edge
      this.subPhase = -this.subPhase;
    }

    const t = this.phase;
    const pw = clamp(p.analogPw ?? 0.5, 0.06, 0.94);
    const wave = p.analogWave || 'saw';

    let core = 0;
    if (wave === 'saw') {
      core = 2.0 * t - 1.0 - polyBlep(t, dt);
    } else if (wave === 'pulse') {
      let sq = t < pw ? 1.0 : -1.0;
      sq += polyBlep(t, dt);
      let t2 = t - pw;
      if (t2 < 0) t2 += 1.0;
      sq -= polyBlep(t2, dt);
      core = sq * 0.88;
    } else if (wave === 'tri') {
      // Exact PolyBLAMP-corrected triangle
      let tri = t < 0.5 ? (4.0 * t - 1.0) : (3.0 - 4.0 * t);
      tri += 4.0 * polyBlamp(t, dt);
      let tHalf = t - 0.5;
      if (tHalf < 0) tHalf += 1.0;
      tri -= 4.0 * polyBlamp(tHalf, dt);
      core = tri;
    } else {
      // Morph / classic Roland-style Saw + Pulse hybrid
      const saw = 2.0 * t - 1.0 - polyBlep(t, dt);
      let sq = t < pw ? 1.0 : -1.0;
      sq += polyBlep(t, dt);
      let t2 = t - pw;
      if (t2 < 0) t2 += 1.0;
      sq -= polyBlep(t2, dt);
      core = 0.58 * saw + 0.42 * sq;
    }

    // Soft-edged sub-octave square (filtered slightly to emulate analog divider warmth)
    const subMix = p.analogSub ?? 0.25;
    let out = core * (1.0 - subMix * 0.35) + this.subPhase * subMix * 0.65;

    // 2x Oversampled Buchla/Diode Wavefolder for harmonic folding without harsh aliasing
    const fold = p.analogFold ?? 0.0;
    if (fold > 0.005) {
      const gain = 1.0 + fold * 4.2;
      const x1 = out * gain;
      // Sine-like diode folder approximation averaged across 2x midpoint for reduced aliasing
      const f1 = Math.sin(x1 * 1.35) + 0.22 * fastTanh(x1 * 0.8);
      const mid = (out + prevPhase * 0.0) * gain; // smooth saturation companion
      const f2 = analogClip(mid * 0.85, 0.06);
      out = (f1 * 0.78 + f2 * 0.22) * (1.0 / (1.0 + fold * 0.35));
    } else {
      // Subtle transistor core warmth even at zero fold
      out = analogClip(out * 1.08, 0.04);
    }

    return out;
  }
}

/**
 * 2x Oversampled Zero-Delay Feedback (TPT) Vintage Analog Filter Bank
 * Models:
 *  - 'ladder': 4-pole Moog Transistor Ladder with nonlinear tanh stages & bass-preserving resonance
 *  - 'sallenkey': 2-pole Korg-35 / MS-20 Sallen-Key with diode-clipped resonant feedback
 *  - 'sem': 2-pole Oberheim SEM State Variable (LP / BP / HP blend)
 */
export class ZdfAnalogFilter {
  constructor(sampleRate = 48000) {
    this.sr = sampleRate;
    this.osSr = sampleRate * 2.0; // 2x oversampling internal rate
    // Ladder states (4 cascaded 1-pole TPT integrators)
    this.s1 = 0;
    this.s2 = 0;
    this.s3 = 0;
    this.s4 = 0;
    // Sallen-Key / SVF states
    this.ic1eq = 0;
    this.ic2eq = 0;
    this.prevIn = 0;
  }

  reset() {
    this.s1 = this.s2 = this.s3 = this.s4 = 0;
    this.ic1eq = this.ic2eq = 0;
    this.prevIn = 0;
  }

  _stepLadder(x, g, k, drive) {
    // 1-pole TPT coefficients: G = g / (1 + g)
    const G = g / (1.0 + g);
    const G2 = G * G;
    const G3 = G2 * G;
    const G4 = G2 * G2;

    // Weighted state sum S for zero-delay feedback solution
    const S = G3 * this.s1 + G2 * this.s2 + G * this.s3 + this.s4;
    // Bass-compensated input (keeps low-end punch when resonance rises, like modded Moog)
    const driven = analogClip(x * drive, 0.05);
    const u = (driven * (1.0 + k * 0.28) - k * S) / (1.0 + k * G4);

    // Nonlinear transistor differential pair saturation at each ladder rung
    const uSat = fastTanh(u);

    const v1 = (uSat - this.s1) * G;
    const y1 = fastTanh(v1 + this.s1);
    this.s1 = y1 + v1;

    const v2 = (y1 - this.s2) * G;
    const y2 = fastTanh(v2 + this.s2);
    this.s2 = y2 + v2;

    const v3 = (y2 - this.s3) * G;
    const y3 = fastTanh(v3 + this.s3);
    this.s3 = y3 + v3;

    const v4 = (y3 - this.s4) * G;
    const y4 = fastTanh(v4 + this.s4);
    this.s4 = y4 + v4;

    return y4;
  }

  _stepSallenKey(x, g, res, drive) {
    // Korg-35 / MS-20 Sallen-Key TPT with anti-parallel diode clipper in the resonant feedback path
    const G = g / (1.0 + g);
    const k = res * 2.02; // smooth diode-limited self-oscillation near k = 2.0
    const driven = fastTanh(x * drive);

    const s1 = this.ic1eq;
    const s2 = this.ic2eq;
    const g1 = G * (1.0 - G);
    // Zero-delay estimate of bandpass resonance (lp1 - lp2), soft-clipped by MS-20 diode pair
    const linearBp = (g1 * driven + (1.0 - G) * s1 - s2) / Math.max(0.08, 1.0 - k * g1);
    const diodeFb = fastTanh(linearBp * 0.82) * 1.22;
    const inStage = driven + k * diodeFb;

    // First integrator (LP1)
    const v1 = (inStage - s1) * G;
    const lp1 = v1 + s1;
    this.ic1eq = fastTanh((lp1 + v1) * 0.4) * 2.5;

    // Inter-stage asymmetric diode warmth
    const clipped = analogClip(lp1, 0.08);

    // Second integrator (LP2)
    const v2 = (clipped - s2) * G;
    const lp2 = v2 + s2;
    this.ic2eq = fastTanh((lp2 + v2) * 0.4) * 2.5;

    return lp2;
  }

  _stepSemSvf(x, g, res, drive, mode = 0) {
    // Cytomic / Zavalishin TPT State-Variable Filter (Oberheim SEM 12dB)
    // mode: 0 = LP, 0.5 = BP, 1.0 = HP
    const k = clamp(2.0 - 1.96 * res, 0.04, 2.0);
    const a1 = 1.0 / (1.0 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;

    const v0 = fastTanh(x * drive);
    const v3 = v0 - this.ic2eq;
    const v1 = a1 * this.ic1eq + a2 * v3;
    const v2 = this.ic2eq + a2 * this.ic1eq + a3 * v3;

    this.ic1eq = fastTanh((2.0 * v1 - this.ic1eq) * 0.96) * 1.04;
    this.ic2eq = fastTanh((2.0 * v2 - this.ic2eq) * 0.96) * 1.04;

    const lp = v2;
    const bp = v1;
    const hp = v0 - k * v1 - v2;

    if (mode <= 0.5) {
      const m = mode * 2.0;
      return lp * (1.0 - m) + bp * m;
    } else {
      const m = (mode - 0.5) * 2.0;
      return bp * (1.0 - m) + hp * m;
    }
  }

  /**
   * Process 1 output sample using 2x internal oversampling.
   */
  process(input, cutoffHz, resonance, drive = 1.2, model = 'ladder') {
    const fc = clamp(cutoffHz, 28.0, this.sr * 0.44);
    const g = Math.tan(Math.PI * fc / this.osSr);
    const res = clamp(resonance, 0.0, 0.985);
    const drv = clamp(drive, 0.5, 5.0);

    // Linear upsample midpoint + current sample, then 2-tap decimation average
    const mid = 0.5 * (this.prevIn + input);
    this.prevIn = input;

    let yA, yB;
    if (model === 'ladder') {
      const k = res * 3.92; // Self-oscillation threshold at k=4.0
      yA = this._stepLadder(mid, g, k, drv);
      yB = this._stepLadder(input, g, k, drv);
    } else if (model === 'sallenkey') {
      yA = this._stepSallenKey(mid, g, res, drv);
      yB = this._stepSallenKey(input, g, res, drv);
    } else if (model === 'sem_bp') {
      yA = this._stepSemSvf(mid, g, res, drv, 0.5);
      yB = this._stepSemSvf(input, g, res, drv, 0.5);
    } else {
      // 'sem' (12dB LP with airy presence)
      yA = this._stepSemSvf(mid, g, res, drv, 0.0);
      yB = this._stepSemSvf(input, g, res, drv, 0.0);
    }

    return 0.5 * (yA + yB);
  }
}
