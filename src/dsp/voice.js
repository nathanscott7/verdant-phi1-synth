/**
 * Hybrid Crossover Voice for VERDANT Phi-1
 * Integrates:
 *  - Analog VCO + ZDF Analog Filter (Ladder / Sallen-Key / SEM)
 *  - Chiptune Digital Sound Chip (NES 2A03 / SID 6581 / YM2612 / DMG-01)
 *  - Physical Modelling Resonator (Waveguide String / Bowed / Reed / Marimba / Glass / Membrane)
 *  - Bidirectional Audio-Rate Crossover Coupling Matrix:
 *      * Chip -> Physical Exciter
 *      * Analog -> Physical Exciter
 *      * Physical -> Analog Filter & Audio-Rate FM
 *      * Physical -> Chip Circuit Bending (Clock Starvation & Phase/Bit Bend)
 *      * Analog -> Chip Vintage DAC Quantizer
 *      * Granular -> Physical Resonator Re-Injection
 */

import { clamp, fastTanh, midiToFreq, AdsrEnvelope, DcBlocker } from './math.js';
import { AnalogOscillator, ZdfAnalogFilter } from './analog.js';
import { ChiptuneCircuit } from './chip.js';
import { PhysicalResonator } from './physical.js';

export class HybridVoice {
  constructor(sampleRate = 48000, voiceIndex = 0) {
    this.sr = sampleRate;
    this.voiceIndex = voiceIndex;

    this.analogOsc = new AnalogOscillator(sampleRate, 1009 + voiceIndex * 97);
    this.analogFilter = new ZdfAnalogFilter(sampleRate);
    this.chip = new ChiptuneCircuit(sampleRate, 0x3A17 + voiceIndex * 313);
    this.physical = new PhysicalResonator(sampleRate, 7001 + voiceIndex * 191);

    this.ampEnv = new AdsrEnvelope(sampleRate);
    this.modEnv = new AdsrEnvelope(sampleRate);
    this.dcOut = new DcBlocker(sampleRate);

    this.active = false;
    this.note = 60;
    this.targetFreq = 261.63;
    this.currentFreq = 261.63;
    this.velocity = 0.85;
    this.age = 0;

    // 1-sample feedback state for bidirectional audio-rate crossover coupling
    this.lastPhysOut = 0;
    this.lastAnalogOut = 0;
    this.lastChipOut = 0;
    // Slight stereo voice spread for lush polyphonic image
    const panOffset = ((voiceIndex % 2 === 0 ? -1 : 1) * (0.14 + (voiceIndex >> 1) * 0.12));
    this.panL = Math.cos((panOffset * 0.5 + 0.5) * Math.PI * 0.5);
    this.panR = Math.sin((panOffset * 0.5 + 0.5) * Math.PI * 0.5);
  }

  noteOn(note, velocity = 0.85, p = {}) {
    this.active = true;
    this.note = note;
    this.velocity = clamp(velocity, 0.05, 1.0);
    this.targetFreq = midiToFreq(note);
    // Slight glide if voice was already playing, instant snap if idle
    if (!this.ampEnv.isActive()) {
      this.currentFreq = this.targetFreq;
    }
    this.age = 0;

    this.ampEnv.setParams(p.envA ?? 0.01, p.envD ?? 0.3, p.envS ?? 0.65, p.envR ?? 0.5);
    this.modEnv.setParams(p.modA ?? 0.008, p.modD ?? 0.22, p.modS ?? 0.25, p.modR ?? 0.35);
    this.ampEnv.gateOn();
    this.modEnv.gateOn();

    // Excite the physical body (pluck / mallet strike / reed attack)
    this.physical.excite(
      this.targetFreq,
      this.velocity,
      p.physModel || 'string',
      p.physStiffness ?? 0.28
    );
  }

  noteOff() {
    this.ampEnv.gateOff();
    this.modEnv.gateOff();
  }

  reset() {
    this.active = false;
    this.ampEnv.reset();
    this.modEnv.reset();
    this.analogFilter.reset();
    this.chip.reset();
    this.physical.reset();
    this.dcOut.reset();
    this.lastPhysOut = 0;
    this.lastAnalogOut = 0;
    this.lastChipOut = 0;
  }

  /**
   * Process 1 sample for this voice.
   * @param {object} p - Synth parameter state
   * @param {number} lfoVal - Organic LFO [-1, 1]
   * @param {number} granReinject - Mono granular shimmer feedback signal for Granular -> Physical crossover
   * @param {Float32Array} outPair - [L, R] accumulator
   */
  process(p, lfoVal, granReinject, outPair) {
    if (!this.active) return;
    this.age++;

    // Keep ADSR parameters live as user turns knobs
    this.ampEnv.setParams(p.envA ?? 0.01, p.envD ?? 0.3, p.envS ?? 0.65, p.envR ?? 0.5);
    this.modEnv.setParams(p.modA ?? 0.008, p.modD ?? 0.22, p.modS ?? 0.25, p.modR ?? 0.35);

    const amp = this.ampEnv.process();
    const mod = this.modEnv.process();

    // Smooth portamento / glide + MIDI Pitch Bend (±2 semitones) + LFO / Mod Wheel vibrato
    const glide = clamp(p.glide ?? 0.0, 0.0, 1.0);
    const glideCoeff = glide < 0.005 ? 1.0 : (1.0 - Math.exp(-1.0 / (glide * 0.28 * this.sr)));
    this.currentFreq += (this.targetFreq - this.currentFreq) * glideCoeff;

    const pitchBend = clamp(p.pitchBend ?? 0.0, -1.0, 1.0);
    const modWheel = clamp(p.modWheel ?? 0.0, 0.0, 1.0);
    const aftertouch = clamp(p.aftertouch ?? 0.0, 0.0, 1.0);
    const bendMult = pitchBend !== 0 ? Math.pow(2, (pitchBend * 2.0) / 12.0) : 1.0;

    // LFO depth boosted smoothly by Mod Wheel (CC #1)
    const effLfoDepth = clamp((p.lfoDepth ?? 0.25) + modWheel * 0.55, 0.0, 1.2);
    const lfoPitch = (p.lfoTarget === 'pitch' || modWheel > 0.02)
      ? (lfoVal * (p.lfoTarget === 'pitch' ? effLfoDepth : modWheel * 0.35) * 0.055)
      : 0;
    const freq = this.currentFreq * bendMult * (1.0 + lfoPitch);

    // Extract Crossover Coupling Matrix depths [0..1]
    const xChipToPhys = clamp(p.xChipToPhys ?? 0.0, 0.0, 1.0);
    const xAnalogToPhys = clamp(p.xAnalogToPhys ?? 0.0, 0.0, 1.0);
    const xPhysToVcf = clamp(p.xPhysToVcf ?? 0.0, 0.0, 1.0);
    const xPhysToChip = clamp(p.xPhysToChip ?? 0.0, 0.0, 1.0);
    const xAnalogToChip = clamp(p.xAnalogToChip ?? 0.0, 0.0, 1.0);
    const xGranToPhys = clamp(p.xGranToPhys ?? 0.0, 0.0, 1.0);

    // ---------------------------------------------------------
    // 1) ANALOG VCO (optionally audio-rate FM'd by Physical Body!)
    // ---------------------------------------------------------
    const physFm = this.lastPhysOut * xPhysToVcf * 0.38;
    const analogRaw = this.analogOsc.process(freq, p, physFm);

    // ---------------------------------------------------------
    // 2) CHIPTUNE DIGITAL CIRCUIT (optionally Circuit-Bent by Physical Body!)
    // ---------------------------------------------------------
    const chipOctMult = p.chipOctave === -1 ? 0.5 : (p.chipOctave === 1 ? 2.0 : 1.0);
    const chipRaw = this.chip.process(freq * chipOctMult, p, this.lastPhysOut, xPhysToChip);

    // ---------------------------------------------------------
    // 3) PHYSICAL MODELLING RESONATOR
    //    Excited by internal mallet/pluck/bow PLUS Audio-Rate Chip & Analog & Granular!
    // ---------------------------------------------------------
    // Aftertouch adds expressive energy into bowed/reed/modal excitation
    const excEnv = 0.22 + 0.78 * mod + aftertouch * 0.35;
    const extExciter =
      (chipRaw * xChipToPhys * 0.62 +
       analogRaw * xAnalogToPhys * 0.58) * excEnv * this.velocity +
      granReinject * xGranToPhys * 0.28;

    const physOctMult = p.physOctave === -1 ? 0.5 : (p.physOctave === 1 ? 2.0 : 1.0);
    const physRaw = this.physical.process(freq * physOctMult, p, clamp(amp + aftertouch * 0.25, 0, 1.2), extExciter);
    this.lastPhysOut = physRaw;

    // ---------------------------------------------------------
    // 4) ANALOG ZDF FILTER (Processes Analog VCO + optional Physical -> Analog VCF routing!)
    // ---------------------------------------------------------
    const baseCut = clamp(p.filterCutoff ?? 2200, 35, 16500);
    const envModAmt = clamp(p.filterEnvAmt ?? 0.45, -1.0, 1.0);
    const lfoCutMod = (p.lfoTarget === 'cutoff' || !p.lfoTarget)
      ? lfoVal * effLfoDepth * 1.4
      : 0;
    // Keytracking (~50%) keeps acoustic & analog timbres balanced across the keyboard
    const keyTrack = Math.pow(freq / 261.63, 0.5);
    // Audio-rate filter cutoff shimmer from Physical body + Aftertouch + Mod Wheel warmth
    const physCutFm = this.lastPhysOut * xPhysToVcf * 0.35;
    const exprCut = aftertouch * 1.4 + modWheel * 0.6;
    const cutoffHz = clamp(
      baseCut * keyTrack * Math.pow(2, envModAmt * mod * 4.2 + lfoCutMod + physCutFm + exprCut),
      35,
      this.sr * 0.43
    );

    const vcfIn = analogRaw * (1.0 - xPhysToVcf * 0.25) + physRaw * xPhysToVcf * 0.95;
    const analogFiltered = this.analogFilter.process(
      vcfIn,
      cutoffHz,
      p.filterRes ?? 0.28,
      p.filterDrive ?? 1.35,
      p.filterModel || 'ladder'
    );
    this.lastAnalogOut = analogFiltered;

    // ---------------------------------------------------------
    // 5) ANALOG -> CHIP VINTAGE DAC QUANTIZER CROSSOVER
    //    Passes smooth Analog (or Analog+Phys) through the vintage 4-9 bit Chip DAC & S&H!
    // ---------------------------------------------------------
    let analogFinal = analogFiltered;
    if (xAnalogToChip > 0.01) {
      const quantized = this.chip.quantizeThroughChipDac(
        analogFiltered,
        p.chipBits ?? 6.0,
        p.chipClock ?? 0.85,
        this.lastPhysOut * xPhysToChip
      );
      analogFinal = analogFiltered * (1.0 - xAnalogToChip) + quantized * xAnalogToChip;
    }

    // Optional LFO modulation on Chip/Physical mix or timbre
    const lfoChipMod = (p.lfoTarget === 'chip') ? (1.0 + lfoVal * (p.lfoDepth ?? 0.25) * 0.45) : 1.0;

    // ---------------------------------------------------------
    // 6) THREE-ENGINE MIX & AMP ENVELOPE
    // ---------------------------------------------------------
    const mixAnalog = clamp(p.mixAnalog ?? 0.6, 0.0, 1.0);
    const mixChip = clamp(p.mixChip ?? 0.4, 0.0, 1.0) * lfoChipMod;
    const mixPhys = clamp(p.mixPhys ?? 0.7, 0.0, 1.0);

    // Note: Physical resonances naturally ring out after note-off!
    // Let physical release tail breathe cleanly via amp envelope while preserving crisp pluck/mallet decay.
    const voiceSum =
      analogFinal * mixAnalog * 0.56 +
      chipRaw * mixChip * 0.44 +
      physRaw * mixPhys * 0.68;

    const shaped = this.dcOut.process(fastTanh(voiceSum * 1.1)) * amp * (0.32 + 0.68 * this.velocity);

    outPair[0] += shaped * this.panL;
    outPair[1] += shaped * this.panR;

    // Auto-deactivate when envelope finishes and residual physical ring is silent
    if (!this.ampEnv.isActive() && Math.abs(shaped) < 0.00005) {
      this.active = false;
    }
  }
}
