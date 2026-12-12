/**
 * High-Fidelity Chiptune Digital Circuit Emulator
 * Bit-accurate / hardware-behavior modeling of 4 iconic vintage sound chips:
 *  1) 'nes2a03' — Ricoh 2A03 (NES APU): 4-step duty pulse, 32-step 4-bit quantized triangle,
 *                 15-bit LFSR noise (White & 93-step Metallic Periodic), nonlinear DAC mixer
 *  2) 'sid6581' — MOS 6581 (C64 SID): 24-bit accumulator, NMOS combined bitwise waveforms
 *                 (Tri+Saw, Pulse+Saw, Pulse+Tri), hardware XOR Ring Mod & Hard Sync, 6581 grit
 *  3) 'ym2612'  — Yamaha YM2612 (Genesis/Mega Drive): 2-op FM with self-feedback, integer/half
 *                 harmonic ratios, and authentic 9-bit DAC crossover "ladder effect"
 *  4) 'dmg'     — Game Boy DMG-01 32-sample 4-bit Wave RAM with morphable chip shapes
 *
 * Also supports:
 *  - Audio-rate "Circuit Bending" / Clock Starvation driven by the Physical Modelling engine
 *  - Standalone Vintage Chip DAC Quantizer + Sample-and-Hold for Analog -> Chip crossover
 */

import { clamp, TWO_PI } from './math.js';

// Authentic NES 2A03 32-step 4-bit triangle LUT (values 15..0..15 normalized to [-1, 1])
const NES_TRI_TABLE = new Float32Array(32);
for (let i = 0; i < 32; i++) {
  const step = i < 16 ? (15 - i) : (i - 16);
  NES_TRI_TABLE[i] = (step / 7.5) - 1.0;
}

// Authentic NES 2A03 4-step pulse duty sequences (8 steps per period)
const NES_DUTY_SEQUENCES = [
  [0, 1, 0, 0, 0, 0, 0, 0], // 12.5%
  [0, 1, 1, 0, 0, 0, 0, 0], // 25.0%
  [0, 1, 1, 1, 1, 0, 0, 0], // 50.0%
  [1, 0, 0, 1, 1, 1, 1, 1], // 75.0% (inverted 25%)
];

// Game Boy DMG-01 32-sample 4-bit Wave RAM presets (values 0..15)
const DMG_WAVE_BANKS = [
  // 0: Hollow Reed / Clarinet-ish 4-bit wave
  [8, 12, 15, 14, 11, 9, 10, 13, 15, 13, 8, 4, 2, 5, 7, 6, 4, 2, 0, 1, 4, 6, 5, 2, 0, 2, 6, 9, 10, 8, 6, 7],
  // 1: Organ / Harmonic Drawbar 4-bit wave
  [8, 13, 15, 13, 12, 14, 15, 11, 7, 9, 12, 10, 6, 5, 8, 9, 7, 4, 2, 5, 8, 6, 2, 0, 1, 4, 3, 1, 0, 2, 5, 6],
  // 2: Glassy Bell / FM-like 4-bit wave
  [8, 15, 12, 4, 10, 15, 8, 1, 6, 13, 9, 3, 8, 11, 5, 2, 7, 10, 4, 0, 6, 12, 7, 2, 8, 14, 10, 3, 9, 14, 11, 5],
  // 3: Gritty Pulse-Saw 4-bit wave
  [15, 15, 14, 13, 12, 11, 10, 9, 15, 14, 12, 10, 8, 6, 4, 2, 7, 6, 5, 4, 3, 2, 1, 0, 6, 5, 4, 3, 2, 1, 0, 0],
];

// YM2612 classic musical FM modulator ratios
const YM_RATIOS = [0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 7.0, 9.0, 11.0];

export class ChiptuneCircuit {
  constructor(sampleRate = 48000, seed = 0x5A3F) {
    this.sr = sampleRate;
    // 24-bit integer phase accumulator (SID / NES / DMG)
    this.acc24 = 0;
    this.modAcc24 = 0; // secondary oscillator for SID ring mod / hard sync & YM2612 modulator
    // 15-bit NES LFSR shift register (must be non-zero)
    this.lfsr = (seed & 0x7FFF) || 1;
    this.lfsrCounter = 0;
    // YM2612 operator feedback memory (2-sample average just like real Yamaha OPN2!)
    this.ymFb1 = 0;
    this.ymFb2 = 0;
    // Clock divider / Zero-Order-Hold register for authentic vintage sample-rate aliasing
    this.holdCounter = 0;
    this.heldSample = 0;
    // Analog -> Chip DAC quantizer hold state
    this.dacHoldCounter = 0;
    this.dacHeld = 0;
  }

  reset() {
    this.acc24 = 0;
    this.modAcc24 = 0;
    this.lfsr = 0x4B21;
    this.lfsrCounter = 0;
    this.ymFb1 = 0;
    this.ymFb2 = 0;
    this.holdCounter = 0;
    this.heldSample = 0;
    this.dacHoldCounter = 0;
    this.dacHeld = 0;
  }

  /**
   * Clock the 15-bit NES APU LFSR (tap 0 XOR tap 1 for White, or tap 0 XOR tap 6 for Metallic 93-step).
   */
  _clockLfsr(metallic) {
    const bit0 = this.lfsr & 1;
    const tap = metallic ? ((this.lfsr >>> 6) & 1) : ((this.lfsr >>> 1) & 1);
    const feedback = bit0 ^ tap;
    this.lfsr = (this.lfsr >>> 1) | (feedback << 14);
    if (this.lfsr === 0) this.lfsr = 1;
    return (this.lfsr & 1) ? 1.0 : -1.0;
  }

  /**
   * Emulate authentic YM2612 9-bit DAC crossover "ladder distortion" (dead-zone jump around zero).
   */
  _ymLadderDac(x, grit = 0.5) {
    const levels = 128; // ~8-9 bit signed
    let q = Math.trunc(x * levels) / levels;
    // Authentic OPN2 ladder offset when crossing zero
    const ladderStep = 0.018 * grit;
    if (q >= 0) q += ladderStep;
    else q -= ladderStep;
    return clamp(q, -1.0, 1.0);
  }

  /**
   * Quantize any signal through the modeled chip DAC (bit truncation + ZOH clock division).
   * Used both internally and by the Analog -> Chip Quantizer crossover!
   */
  quantizeThroughChipDac(input, bits = 6, clockRateRatio = 1.0, bendMod = 0) {
    // clockRateRatio in (0.04 .. 1.0): lower = grittier sample-and-hold aliasing
    const effRate = clamp(clockRateRatio * (1.0 + bendMod * 0.65), 0.03, 1.0);
    this.dacHoldCounter += effRate;
    if (this.dacHoldCounter >= 1.0) {
      this.dacHoldCounter -= Math.floor(this.dacHoldCounter);
      const effBits = clamp(bits - Math.abs(bendMod) * 2.5, 2.5, 12.0);
      const steps = Math.pow(2, effBits - 1);
      // Mid-riser quantization mimics uncalibrated R-2R vintage DACs
      this.dacHeld = clamp((Math.floor(input * steps) + 0.5) / steps, -1.0, 1.0);
    }
    return this.dacHeld;
  }

  /**
   * Process 1 sample of the selected chiptune digital sound chip.
   * @param {number} freq - Note frequency in Hz
   * @param {object} p - Chip parameters
   * @param {number} bendIn - Audio-rate physical signal for circuit-bending / clock modulation
   * @param {number} bendAmt - Circuit bend coupling depth [0..1]
   */
  process(freq, p, bendIn = 0, bendAmt = 0) {
    const model = p.chipModel || 'nes2a03';
    const paramA = clamp(p.chipParamA ?? 0.35, 0.0, 1.0); // Duty / Comb Wave / FM Index / Wave Bank
    const paramB = clamp(p.chipParamB ?? 0.3, 0.0, 1.0);  // Tri-Noise / Ring-Sync / FM Ratio / Poly Grit
    const bitDepth = clamp(p.chipBits ?? 6.0, 2.5, 12.0);
    const clockDiv = clamp(p.chipClock ?? 0.85, 0.06, 1.0); // 1.0 = full rate, lower = crunchy clock divide

    // Circuit bending: physical vibration modulates master clock & phase increment!
    const bendSignal = bendIn * bendAmt;
    const bentFreq = clamp(freq * (1.0 + bendSignal * 0.48), 16.0, this.sr * 0.45);

    // 24-bit phase step (16,777,216 = 2^24)
    const inc24 = Math.floor((bentFreq / this.sr) * 16777216);
    const prevAcc = this.acc24;
    this.acc24 = (this.acc24 + inc24) & 0xFFFFFF;
    const wrapped = this.acc24 < prevAcc;

    let raw = 0;

    if (model === 'nes2a03') {
      // 1) 4-step Duty Pulse channel
      const dutyIdx = Math.min(3, Math.floor(paramA * 3.999));
      const step8 = (this.acc24 >>> 21) & 7; // top 3 bits -> 0..7
      const pulseBit = NES_DUTY_SEQUENCES[dutyIdx][step8];
      const pulseVal = pulseBit ? 1.0 : 0.0;

      // 2) 32-step 4-bit Triangle channel (authentic 1 octave lower or unison harmonic bed)
      const triStep = (this.acc24 >>> 19) & 31; // top 5 bits -> 0..31
      const triVal = NES_TRI_TABLE[triStep];

      // 3) 15-bit LFSR Noise (metallic mode 1 when paramB > 0.65)
      const noisePeriod = Math.max(1, Math.floor((this.sr / (bentFreq * (4.0 + paramB * 12.0)))));
      this.lfsrCounter++;
      if (this.lfsrCounter >= noisePeriod) {
        this.lfsrCounter = 0;
        this._clockLfsr(paramB > 0.6);
      }
      const noiseVal = (this.lfsr & 1) ? 1.0 : -1.0;

      // Authentic NES nonlinear resistor-network DAC mixer approximation
      const pulseOut = pulseVal > 0 ? (95.88 / (8128.0 / 12.0 + 100.0)) : 0.0; // ~0.123
      const pulseNorm = (pulseOut * 14.0) - 0.85;
      const triMix = clamp(paramB * 1.4, 0, 1);
      const noiseMix = Math.max(0, (paramB - 0.55) * 1.15);
      raw = pulseNorm * (1.0 - triMix * 0.45) + triVal * triMix * 0.72 + noiseVal * noiseMix * 0.42;
    } else if (model === 'sid6581') {
      // Secondary modulator oscillator at harmonic/detuned ratio for Ring Mod & Hard Sync
      const modRatio = 0.5 + Math.floor(paramB * 5.0) * 0.5 + paramB * 0.03;
      const modInc24 = Math.floor((bentFreq * modRatio / this.sr) * 16777216);
      const prevMod = this.modAcc24;
      this.modAcc24 = (this.modAcc24 + modInc24) & 0xFFFFFF;
      const modWrapped = this.modAcc24 < prevMod;

      // Hard Sync resets carrier accumulator when modulator wraps (for upper paramB range)
      if (paramB > 0.62 && modWrapped) {
        this.acc24 = 0;
      }

      // 12-bit SID waveform DAC values (0..4095)
      const top12 = (this.acc24 >>> 12) & 0xFFF;
      const saw12 = top12;
      // Hardware XOR Ring Modulation flips triangle MSB using modulator's MSB!
      const msbCarrier = (this.acc24 >>> 23) & 1;
      const msbMod = (this.modAcc24 >>> 23) & 1;
      const ringBit = paramB > 0.18 ? (msbCarrier ^ msbMod) : msbCarrier;
      const tri12 = (ringBit ? (~top12 & 0x7FF) : (top12 & 0x7FF)) << 1;

      const pw12 = Math.floor(clamp(0.12 + paramA * 0.76, 0.08, 0.92) * 4095);
      const pulse12 = top12 >= pw12 ? 0xFFF : 0x000;

      // Authentic SID 6581 combined waveform NMOS pull-down (bitwise AND of active wave DACs!)
      let dac12;
      if (paramA < 0.25) {
        dac12 = saw12;
      } else if (paramA < 0.50) {
        dac12 = pulse12;
      } else if (paramA < 0.75) {
        // Combined Saw + Tri NMOS pull-down (iconic nasal C64 timbre!)
        dac12 = (saw12 & tri12);
      } else {
        // Combined Pulse + Saw NMOS pull-down (sharp metallic lead!)
        dac12 = (pulse12 & saw12);
      }
      // Subtle 6581 nonlinear DAC distortion
      raw = (dac12 / 2047.5) - 1.0;
      raw = raw - 0.12 * raw * raw; // characteristic asymmetric 6581 warmth
    } else if (model === 'ym2612') {
      // Yamaha OPN2 2-Operator FM with authentic 2-sample self-feedback & 9-bit ladder DAC
      const ratioIdx = Math.min(YM_RATIOS.length - 1, Math.floor(paramB * YM_RATIOS.length));
      const ratio = YM_RATIOS[ratioIdx];
      const modInc24 = Math.floor((bentFreq * ratio / this.sr) * 16777216);
      this.modAcc24 = (this.modAcc24 + modInc24) & 0xFFFFFF;

      // 10-bit quantized phase lookup just like YM2612 phase generator
      const modPhase = ((this.modAcc24 >>> 14) & 1023) / 1024.0 * TWO_PI;
      const fbAmt = paramA * 2.2;
      const fbTerm = 0.5 * (this.ymFb1 + this.ymFb2) * fbAmt;
      const modOut = Math.sin(modPhase + fbTerm);
      this.ymFb2 = this.ymFb1;
      this.ymFb1 = modOut;

      // Carrier phase modulated by modulator + physical circuit-bend FM!
      const carPhase = ((this.acc24 >>> 14) & 1023) / 1024.0 * TWO_PI;
      const fmIndex = 0.4 + paramA * 5.8 + bendSignal * 2.2;
      const carOut = Math.sin(carPhase + modOut * fmIndex);

      raw = this._ymLadderDac(carOut, 0.55 + (1.0 - bitDepth / 12.0) * 0.8);
    } else {
      // 'dmg' — Game Boy 32-sample 4-bit Wave RAM with smooth bank morph + LFSR poly grit
      const bankPos = paramA * (DMG_WAVE_BANKS.length - 1);
      const b0 = Math.floor(bankPos);
      const b1 = Math.min(DMG_WAVE_BANKS.length - 1, b0 + 1);
      const frac = bankPos - b0;

      const idx32 = (this.acc24 >>> 19) & 31;
      const s0 = DMG_WAVE_BANKS[b0][idx32];
      const s1 = DMG_WAVE_BANKS[b1][idx32];
      // Quantize morphed wave back to authentic 4-bit (0..15)
      const val4 = Math.round(s0 + (s1 - s0) * frac);
      let wave = (val4 / 7.5) - 1.0;

      // Optional metallic poly-counter grit
      if (paramB > 0.05) {
        if (wrapped) this._clockLfsr(true);
        const lfsrBit = (this.lfsr & 1) ? 1.0 : -1.0;
        wave = wave * (1.0 - paramB * 0.35) + (wave * lfsrBit) * paramB * 0.35;
      }
      raw = wave;
    }

    // Master Chip Clock Divider (ZOH aliasing) + Bit-Depth Truncation
    const effClock = clamp(clockDiv * (1.0 + bendSignal * 0.55), 0.04, 1.0);
    this.holdCounter += effClock;
    if (this.holdCounter >= 1.0) {
      this.holdCounter -= Math.floor(this.holdCounter);
      const effBits = clamp(bitDepth - Math.abs(bendSignal) * 2.2, 2.5, 12.0);
      const steps = Math.pow(2, effBits - 1);
      this.heldSample = clamp(Math.round(raw * steps) / steps, -1.0, 1.0);
    }

    return this.heldSample;
  }
}
