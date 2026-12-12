/**
 * VERDANT Phi-1 Complete Polyphonic Synthesizer Engine
 * Runs identically inside:
 *  - Web Audio AudioWorkletProcessor (dedicated real-time audio thread)
 *  - ScriptProcessorNode fallback (if sandboxed iframe CSP blocks blob: workers)
 *  - Node.js offline verification & test harness
 */

import { clamp, fastTanh } from './math.js';
import { HybridVoice } from './voice.js';
import { GranularCloud } from './granular.js';
import { OrganicLfo, BbdChorus, BotanicalReverb } from './effects.js';

export const DEFAULT_PARAMS = {
  // Master & MIDI Expression
  masterVolume: 0.72,
  glide: 0.04,
  pitchBend: 0.0,
  modWheel: 0.0,
  aftertouch: 0.0,
  // Mix
  mixAnalog: 0.58,
  mixChip: 0.36,
  mixPhys: 0.74,
  // Analog Circuit
  analogWave: 'saw',
  analogPw: 0.46,
  analogSub: 0.28,
  analogFold: 0.16,
  analogDrift: 0.25,
  filterModel: 'ladder',
  filterCutoff: 2400,
  filterRes: 0.32,
  filterDrive: 1.45,
  filterEnvAmt: 0.45,
  // Chiptune Digital Circuit
  chipModel: 'sid6581',
  chipParamA: 0.56,
  chipParamB: 0.34,
  chipBits: 6.5,
  chipClock: 0.88,
  chipOctave: 0,
  // Physical Modelling
  physModel: 'marimba',
  physDamping: 0.28,
  physStiffness: 0.30,
  physPosition: 0.24,
  physExciter: 0.78,
  physSustain: 0.76,
  physOctave: 0,
  // Crossover Coupling Matrix (Analog <-> Digital <-> Physical <-> Granular!)
  xChipToPhys: 0.48,
  xAnalogToPhys: 0.22,
  xPhysToVcf: 0.36,
  xPhysToChip: 0.18,
  xAnalogToChip: 0.12,
  xGranToPhys: 0.15,
  // Granular Cloud
  granMix: 0.36,
  granFreeze: false,
  granDensity: 18,
  granSize: 125,
  granPos: 0.24,
  granSpray: 0.28,
  granPitch: 0,
  granShimmer: 0.32,
  granScale: 'lydian',
  granWindow: 'hann',
  granSpread: 0.72,
  granFeedback: 0.28,
  // Envelopes & Organic LFO
  envA: 0.008,
  envD: 0.42,
  envS: 0.58,
  envR: 0.85,
  modA: 0.006,
  modD: 0.28,
  modS: 0.22,
  modR: 0.45,
  lfoRate: 0.65,
  lfoDepth: 0.24,
  lfoShape: 'chaos',
  lfoTarget: 'cutoff',
  // Space & Warmth
  chorusMix: 0.28,
  reverbMix: 0.32,
  reverbSize: 0.62,
};

export class VerdantEngine {
  constructor(sampleRate = 48000, maxVoices = 6) {
    this.sr = sampleRate;
    this.maxVoices = maxVoices;
    this.params = { ...DEFAULT_PARAMS };

    this.voices = Array.from({ length: maxVoices }, (_, i) => new HybridVoice(sampleRate, i));
    this.granular = new GranularCloud(sampleRate, 2.5);
    this.lfo = new OrganicLfo(sampleRate, 0x7109);
    this.chorus = new BbdChorus(sampleRate);
    this.reverb = new BotanicalReverb(sampleRate);

    this.sustainPedal = false;
    this.sustainedNotes = new Set();

    // Scratch pairs to avoid GC allocations in audio callback
    this._voicePair = new Float32Array(2);
    this._granPair = new Float32Array(2);
    this._chorusPair = new Float32Array(2);
    this._revPair = new Float32Array(2);

    // Telemetry ring buffer for real-time Oscilloscope + Spectrum + Meters
    this.scopeSize = 256;
    this.scopeL = new Float32Array(this.scopeSize);
    this.scopeR = new Float32Array(this.scopeSize);
    this.scopeIdx = 0;
    this.peakL = 0;
    this.peakR = 0;
    this.lastGranMono = 0;
  }

  setParams(patch) {
    if (!patch || typeof patch !== 'object') return;
    Object.assign(this.params, patch);
  }

  setParam(key, value) {
    this.params[key] = value;
  }

  noteOn(note, velocity = 0.85) {
    this.sustainedNotes.delete(note);
    // 1) Reuse existing voice playing same note to avoid phase buildup
    let chosen = this.voices.find(v => v.active && v.note === note);
    // 2) Otherwise pick an inactive voice
    if (!chosen) {
      chosen = this.voices.find(v => !v.active);
    }
    // 3) Otherwise steal the oldest voice (prefer releasing voices first)
    if (!chosen) {
      let best = this.voices[0];
      for (const v of this.voices) {
        const vReleasing = v.ampEnv.state === 4;
        const bReleasing = best.ampEnv.state === 4;
        if (vReleasing && !bReleasing) best = v;
        else if (vReleasing === bReleasing && v.age > best.age) best = v;
      }
      chosen = best;
    }
    chosen.noteOn(note, velocity, this.params);
  }

  noteOff(note) {
    if (this.sustainPedal) {
      this.sustainedNotes.add(note);
      return;
    }
    for (const v of this.voices) {
      if (v.active && v.note === note) {
        v.noteOff();
      }
    }
  }

  setSustain(down) {
    this.sustainPedal = !!down;
    if (!this.sustainPedal) {
      for (const n of this.sustainedNotes) {
        for (const v of this.voices) {
          if (v.active && v.note === n) v.noteOff();
        }
      }
      this.sustainedNotes.clear();
    }
  }

  allNotesOff() {
    this.sustainedNotes.clear();
    for (const v of this.voices) {
      v.noteOff();
    }
  }

  panic() {
    this.sustainedNotes.clear();
    for (const v of this.voices) v.reset();
    this.granular.reset();
    this.chorus.reset();
    this.reverb.reset();
    this.lastGranMono = 0;
  }

  /**
   * Render a stereo block of `numSamples` into `outL` and `outR` Float32Arrays.
   */
  processBlock(outL, outR, numSamples) {
    const p = this.params;
    const masterVol = clamp(p.masterVolume ?? 0.72, 0.0, 1.25);
    const granMix = clamp(p.granMix ?? 0.35, 0.0, 1.0);
    const chorusMix = clamp(p.chorusMix ?? 0.25, 0.0, 1.0);
    const reverbMix = clamp(p.reverbMix ?? 0.3, 0.0, 1.0);
    const reverbSize = clamp(p.reverbSize ?? 0.6, 0.0, 1.0);

    const vp = this._voicePair;
    const gp = this._granPair;
    const cp = this._chorusPair;
    const rp = this._revPair;

    let maxL = 0;
    let maxR = 0;

    for (let s = 0; s < numSamples; s++) {
      const lfoVal = this.lfo.process(p.lfoRate ?? 0.65, p.lfoShape || 'chaos');

      // 1) Sum active hybrid voices
      vp[0] = 0;
      vp[1] = 0;
      for (let v = 0; v < this.maxVoices; v++) {
        if (this.voices[v].active) {
          this.voices[v].process(p, lfoVal, this.lastGranMono, vp);
        }
      }

      // Polyphonic headroom scaling
      const dryL = vp[0] * 0.56;
      const dryR = vp[1] * 0.56;

      // 2) Stereo Micro-Sound Granular Cloud
      this.granular.process(dryL, dryR, p, gp);
      this.lastGranMono = (gp[0] + gp[1]) * 0.5;

      const postGranL = dryL * (1.0 - granMix * 0.48) + gp[0] * granMix;
      const postGranR = dryR * (1.0 - granMix * 0.48) + gp[1] * granMix;

      // 3) BBD Analog Stereo Chorus
      this.chorus.process(postGranL, postGranR, chorusMix, cp);

      // 4) Botanical Greenhouse FDN Reverb
      this.reverb.process(cp[0], cp[1], reverbMix, reverbSize, rp);

      // 5) Analog Tape Safety Limiter (soft tanh ceiling guarantees zero harsh digital clipping)
      const finalL = fastTanh(rp[0] * masterVol * 1.15);
      const finalR = fastTanh(rp[1] * masterVol * 1.15);

      outL[s] = finalL;
      outR[s] = finalR;

      // Telemetry capture (scope + peak meters)
      this.scopeL[this.scopeIdx] = finalL;
      this.scopeR[this.scopeIdx] = finalR;
      this.scopeIdx = (this.scopeIdx + 1) % this.scopeSize;

      const aL = Math.abs(finalL);
      const aR = Math.abs(finalR);
      if (aL > maxL) maxL = aL;
      if (aR > maxR) maxR = aR;
    }

    this.peakL = this.peakL * 0.7 + maxL * 0.3;
    this.peakR = this.peakR * 0.7 + maxR * 0.3;
  }

  getTelemetry() {
    let activeVoices = 0;
    for (const v of this.voices) {
      if (v.active) activeVoices++;
    }
    // Unwrap circular scope buffer chronologically
    const orderedL = new Float32Array(this.scopeSize);
    const orderedR = new Float32Array(this.scopeSize);
    for (let i = 0; i < this.scopeSize; i++) {
      const idx = (this.scopeIdx + i) % this.scopeSize;
      orderedL[i] = this.scopeL[idx];
      orderedR[i] = this.scopeR[idx];
    }
    return {
      activeVoices,
      peakL: this.peakL,
      peakR: this.peakR,
      scopeL: orderedL,
      scopeR: orderedR,
      granular: this.granular.getTelemetry(),
    };
  }
}
