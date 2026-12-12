import test from 'node:test';
import assert from 'node:assert/strict';

import { VerdantEngine, DEFAULT_PARAMS } from '../src/dsp/engine.js';
import { ZdfAnalogFilter } from '../src/dsp/analog.js';
import { ChiptuneCircuit } from '../src/dsp/chip.js';
import { PhysicalResonator } from '../src/dsp/physical.js';
import { GranularCloud } from '../src/dsp/granular.js';
import { FACTORY_PRESETS } from '../src/presets.js';

const SR = 48000;

function computeStats(buf) {
  let sumSq = 0;
  let peak = 0;
  let hasBad = false;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    if (!Number.isFinite(v)) { hasBad = true; break; }
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  return { rms: Math.sqrt(sumSq / buf.length), peak, hasBad };
}

/**
 * Simple DFT peak finder around expected frequency to check physical waveguide tuning accuracy.
 */
function findFundamentalHz(buf, sr, minHz, maxHz) {
  const N = Math.min(buf.length, 4096);
  let bestFreq = minHz;
  let bestMag = -1;
  // Scan in 1 Hz increments
  for (let f = minHz; f <= maxHz; f += 1.0) {
    let re = 0, im = 0;
    const w = (2 * Math.PI * f) / sr;
    for (let n = 0; n < N; n++) {
      const win = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
      const s = buf[n] * win;
      re += s * Math.cos(w * n);
      im -= s * Math.sin(w * n);
    }
    const mag = Math.hypot(re, im);
    if (mag > bestMag) {
      bestMag = mag;
      bestFreq = f;
    }
  }
  return bestFreq;
}

test('All 12 factory presets render cleanly with healthy level and zero NaN/Inf', () => {
  for (const preset of FACTORY_PRESETS) {
    const engine = new VerdantEngine(SR, 6);
    engine.setParams(preset.params);
    // Play a Solarpunk Lydian triad (C4, E4, B4)
    engine.noteOn(60, 0.9);
    engine.noteOn(64, 0.85);
    engine.noteOn(71, 0.8);

    const blocks = 60; // ~160ms of audio
    const blockSize = 128;
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    const fullL = new Float32Array(blocks * blockSize);
    const fullR = new Float32Array(blocks * blockSize);

    for (let b = 0; b < blocks; b++) {
      engine.processBlock(outL, outR, blockSize);
      fullL.set(outL, b * blockSize);
      fullR.set(outR, b * blockSize);
    }

    const sL = computeStats(fullL);
    const sR = computeStats(fullR);

    assert.equal(sL.hasBad, false, `Preset ${preset.id} produced NaN/Inf on L`);
    assert.equal(sR.hasBad, false, `Preset ${preset.id} produced NaN/Inf on R`);
    assert.ok(sL.peak <= 1.001, `Preset ${preset.id} L peak exceeded ceiling: ${sL.peak}`);
    assert.ok(sR.peak <= 1.001, `Preset ${preset.id} R peak exceeded ceiling: ${sR.peak}`);
    assert.ok(sL.rms > 0.015, `Preset ${preset.id} L RMS too quiet: ${sL.rms}`);
    assert.ok(sR.rms > 0.015, `Preset ${preset.id} R RMS too quiet: ${sR.rms}`);
  }
});

test('Extreme crossover feedback stress test remains strictly bounded and finite', () => {
  const engine = new VerdantEngine(SR, 6);
  engine.setParams({
    ...DEFAULT_PARAMS,
    mixAnalog: 1.0,
    mixChip: 1.0,
    mixPhys: 1.0,
    filterModel: 'sallenkey',
    filterCutoff: 3200,
    filterRes: 0.98,
    filterDrive: 4.8,
    xChipToPhys: 1.0,
    xAnalogToPhys: 1.0,
    xPhysToVcf: 1.0,
    xPhysToChip: 1.0,
    xAnalogToChip: 1.0,
    xGranToPhys: 1.0,
    granMix: 0.9,
    granFeedback: 0.82,
    granDensity: 45,
    reverbMix: 0.8,
    reverbSize: 0.98,
  });

  // Trigger all 6 voices simultaneously
  [48, 55, 60, 64, 67, 71].forEach(n => engine.noteOn(n, 1.0));

  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  for (let b = 0; b < 300; b++) { // ~0.8 seconds
    engine.processBlock(outL, outR, 128);
    const sL = computeStats(outL);
    const sR = computeStats(outR);
    assert.equal(sL.hasBad, false, `Stress test NaN/Inf at block ${b}`);
    assert.equal(sR.hasBad, false, `Stress test NaN/Inf at block ${b}`);
    assert.ok(sL.peak <= 1.001 && sR.peak <= 1.001, `Peak out of bounds at block ${b}`);
  }
});

test('Analog ZDF Ladder, Sallen-Key, and SEM filters attenuate high frequencies accurately', () => {
  for (const model of ['ladder', 'sallenkey', 'sem']) {
    const fltLow = new ZdfAnalogFilter(SR);
    const fltHigh = new ZdfAnalogFilter(SR);
    const N = 4096;
    const lowOut = new Float32Array(N);
    const highOut = new Float32Array(N);

    for (let i = 0; i < N; i++) {
      const sLow = Math.sin((2 * Math.PI * 150 * i) / SR) * 0.5;
      const sHigh = Math.sin((2 * Math.PI * 4500 * i) / SR) * 0.5;
      lowOut[i] = fltLow.process(sLow, 600, 0.15, 1.0, model);
      highOut[i] = fltHigh.process(sHigh, 600, 0.15, 1.0, model);
    }

    const lowRms = computeStats(lowOut.subarray(1024)).rms;
    const highRms = computeStats(highOut.subarray(1024)).rms;
    assert.ok(
      lowRms > highRms * 5.0,
      `Filter ${model} should strongly attenuate 4500Hz vs 150Hz at fc=600Hz (low=${lowRms}, high=${highRms})`
    );
  }
});

test('Physical Modelling Karplus-Strong waveguide tracks target pitch accurately via Thiran allpass', () => {
  for (const targetHz of [261.63, 440.0]) {
    const phys = new PhysicalResonator(SR, 123);
    phys.excite(targetHz, 0.95, 'string', 0.05);
    const params = {
      physModel: 'string',
      physDamping: 0.15,
      physStiffness: 0.0,
      physPosition: 0.25,
      physExciter: 1.0,
      physSustain: 0.94,
    };
    const buf = new Float32Array(8192);
    for (let i = 0; i < buf.length; i++) {
      buf[i] = phys.process(targetHz, params, 1.0, 0.0);
    }
    // Analyze steady portion after initial pluck transient
    const detected = findFundamentalHz(buf.subarray(2048, 6144), SR, targetHz - 40, targetHz + 40);
    const errPct = Math.abs(detected - targetHz) / targetHz * 100;
    assert.ok(
      errPct < 1.5,
      `Waveguide pitch error too large for ${targetHz}Hz: detected ${detected}Hz (${errPct.toFixed(2)}%)`
    );
  }
});

test('Crossover verification: Chip -> Physical excites silent physical body & Physical -> Chip bends circuit', () => {
  // 1) Chip -> Physical Exciter test (internal physical exciter = 0, mixAnalog = 0, mixChip = 0)
  const engOff = new VerdantEngine(SR, 2);
  const engOn = new VerdantEngine(SR, 2);
  const baseCfg = {
    ...DEFAULT_PARAMS,
    mixAnalog: 0.0,
    mixChip: 0.0,
    mixPhys: 1.0,
    physModel: 'marimba',
    physExciter: 0.0, // zero acoustic mallet! ONLY chip can excite it
    xAnalogToPhys: 0.0,
    xGranToPhys: 0.0,
    granMix: 0.0,
    chorusMix: 0.0,
    reverbMix: 0.0,
  };
  engOff.setParams({ ...baseCfg, xChipToPhys: 0.0 });
  engOn.setParams({ ...baseCfg, xChipToPhys: 0.85 });

  engOff.noteOn(60, 0.9);
  engOn.noteOn(60, 0.9);

  const lOff = new Float32Array(2048);
  const rOff = new Float32Array(2048);
  const lOn = new Float32Array(2048);
  const rOn = new Float32Array(2048);
  engOff.processBlock(lOff, rOff, 2048);
  engOn.processBlock(lOn, rOn, 2048);

  const rmsOff = computeStats(lOff).rms;
  const rmsOn = computeStats(lOn).rms;
  assert.ok(rmsOff < 0.001, `Expected silent physical body with 0 exciters, got rms=${rmsOff}`);
  assert.ok(rmsOn > 0.04, `Expected Chip -> Physical crossover to excite marimba, got rms=${rmsOn}`);

  // 2) Physical -> Chip circuit bending test
  const chipClean = new ChiptuneCircuit(SR, 999);
  const chipBent = new ChiptuneCircuit(SR, 999);
  const cp = { chipModel: 'sid6581', chipParamA: 0.6, chipParamB: 0.3, chipBits: 6, chipClock: 0.8 };
  let diffSum = 0;
  for (let i = 0; i < 2048; i++) {
    const physWave = Math.sin((2 * Math.PI * 190 * i) / SR);
    const a = chipClean.process(261.63, cp, 0, 0);
    const b = chipBent.process(261.63, cp, physWave, 0.8);
    diffSum += Math.abs(a - b);
  }
  assert.ok(diffSum / 2048 > 0.1, `Expected Physical -> Chip circuit bending to visibly alter chip output`);
});

test('Granular Freeze retains and replays buffered micro-grains after input goes silent', () => {
  const gran = new GranularCloud(SR, 1.0);
  const p = {
    granMix: 1.0,
    granFreeze: false,
    granDensity: 30,
    granSize: 80,
    granPos: 0.25,
    granSpray: 0.1,
    granPitch: 0,
    granShimmer: 0.0,
    granFeedback: 0.0,
  };
  const pair = new Float32Array(2);
  // Feed 0.4s of audio into ring buffer
  for (let i = 0; i < Math.floor(SR * 0.4); i++) {
    const s = Math.sin((2 * Math.PI * 330 * i) / SR) * 0.7;
    gran.process(s, s, p, pair);
  }
  // Enable Freeze and feed 0.5s of total silence
  const pFrozen = { ...p, granFreeze: true };
  const frozenOut = new Float32Array(Math.floor(SR * 0.5));
  for (let i = 0; i < frozenOut.length; i++) {
    gran.process(0, 0, pFrozen, pair);
    frozenOut[i] = pair[0];
  }
  const tailStats = computeStats(frozenOut.subarray(Math.floor(SR * 0.25)));
  assert.ok(tailStats.rms > 0.05, `Frozen granular cloud should keep sounding from frozen buffer, got rms=${tailStats.rms}`);
});

test('MIDI Pitch Bend shifts synthesized oscillator frequency accurately (+2 semitones)', () => {
  const mkTone = (bend) => {
    const eng = new VerdantEngine(SR, 1);
    eng.setParams({
      ...DEFAULT_PARAMS,
      mixAnalog: 1.0, mixChip: 0.0, mixPhys: 0.0,
      analogWave: 'tri', analogSub: 0, analogFold: 0, analogDrift: 0,
      filterCutoff: 12000, filterRes: 0, filterEnvAmt: 0,
      granMix: 0, chorusMix: 0, reverbMix: 0, lfoDepth: 0,
      pitchBend: bend,
    });
    eng.noteOn(69, 0.9); // A4 = 440 Hz
    const outL = new Float32Array(8192);
    const outR = new Float32Array(8192);
    eng.processBlock(outL, outR, 8192);
    return findFundamentalHz(outL.subarray(2048, 6144), SR, 400, 540);
  };
  const fBase = mkTone(0.0);
  const fUp = mkTone(1.0); // +2 semitones -> B4 ~493.88 Hz
  assert.ok(Math.abs(fBase - 440) < 6, `Expected ~440Hz unbent, got ${fBase}Hz`);
  assert.ok(Math.abs(fUp - 493.88) < 8, `Expected ~494Hz at +1.0 pitch bend, got ${fUp}Hz`);
});

test('Alesis VI49 automatic MIDI maps keys, 12 knobs (CC20-31), 16 pads (N36-51), switches, transport, and MIDI Learn', async () => {
  const { AlesisVi49Controller } = await import('../src/midi-vi49.js');
  const events = [];
  const ctrl = new AlesisVi49Controller({
    noteOn: (n, v) => events.push(['noteOn', n, Math.round(v * 100)]),
    noteOff: (n) => events.push(['noteOff', n]),
    setParamNorm: (k, norm, cc) => events.push(['cc', k, Math.round(norm * 100), cc]),
    setParamRaw: (k, val) => events.push(['raw', k, Number(val.toFixed(2))]),
    setSustain: (d) => events.push(['sustain', d]),
    loadPreset: (i) => events.push(['preset', i]),
    prevPreset: () => events.push(['prev']),
    nextPreset: () => events.push(['next']),
    toggleFreeze: () => events.push(['freeze']),
    crossPollinate: () => events.push(['pollinate']),
    toggleSeq: () => events.push(['seq']),
    panic: () => events.push(['panic']),
  });

  // 1) Piano keys on Ch 1 (including Note 36 which must play as a key on Ch 1 in Auto pad mode!)
  ctrl.handleMessage([0x90, 36, 100]);
  ctrl.handleMessage([0x80, 36, 0]);
  assert.deepEqual(events.slice(0, 2), [['noteOn', 36, 79], ['noteOff', 36]]);

  // 2) Pitch Bend, Mod Wheel (CC1), Aftertouch (0xD0), Sustain (CC64)
  events.length = 0;
  ctrl.handleMessage([0xE0, 0x00, 0x7F]); // ~+1.0 pitch bend
  ctrl.handleMessage([0xB0, 1, 64]);      // ~50% mod wheel
  ctrl.handleMessage([0xD0, 100]);        // ~79% aftertouch
  ctrl.handleMessage([0xB0, 64, 127]);    // sustain down
  assert.equal(events[0][0], 'raw');
  assert.equal(events[0][1], 'pitchBend');
  assert.ok(events[0][2] > 0.95);
  assert.deepEqual(events[1], ['raw', 'modWheel', 0.5]);
  assert.deepEqual(events[2], ['raw', 'aftertouch', 0.79]);
  assert.deepEqual(events[3], ['sustain', true]);

  // 3) 12 Knobs (CC20..31) in Bank A and Bank B
  events.length = 0;
  ctrl.handleMessage([0xB0, 20, 127]); // K1 -> filterCutoff
  ctrl.handleMessage([0xB0, 27, 64]);  // K8 -> xChipToPhys
  ctrl.setKnobBank('B');
  ctrl.handleMessage([0xB0, 29, 100]); // K10 Bank B -> granDensity
  assert.deepEqual(events[0], ['cc', 'filterCutoff', 100, 20]);
  assert.deepEqual(events[1], ['cc', 'xChipToPhys', 50, 27]);
  assert.deepEqual(events[2], ['cc', 'granDensity', 79, 29]);

  // 4) 16 Velocity Pads on Ch 10 (0x99 / 0x89): Pad 1 (N36) triggers 5-note Cmaj9 chord, Pad 13 (N48) toggles Freeze
  events.length = 0;
  ctrl.handleMessage([0x99, 36, 110]);
  assert.equal(events.filter(e => e[0] === 'noteOn').length, 5);
  ctrl.handleMessage([0x89, 36, 0]);
  assert.equal(events.filter(e => e[0] === 'noteOff').length, 5);
  events.length = 0;
  ctrl.handleMessage([0x99, 48, 127]); // Pad 13 -> Freeze
  assert.deepEqual(events[0], ['freeze']);

  // 5) Switches (CC48..59 -> Presets 1..12) & Transport (CC119 Play, CC114 Rec/Pollinate, MMC Stop)
  events.length = 0;
  ctrl.handleMessage([0xB0, 50, 127]); // Switch 3 -> Preset idx 2
  ctrl.handleMessage([0xB0, 119, 127]); // Transport Play
  ctrl.handleMessage([0xB0, 114, 127]); // Transport Rec -> Cross-Pollinate
  ctrl.handleMessage([0xF0, 0x7F, 0x7F, 0x06, 0x01, 0xF7]); // MMC Stop -> Panic
  assert.deepEqual(events, [['preset', 2], ['seq'], ['pollinate'], ['panic']]);

  // 6) MIDI Learn binds arbitrary CC99 -> analogFold
  events.length = 0;
  ctrl.startLearn('analogFold');
  ctrl.handleMessage([0xB0, 99, 90]);
  assert.deepEqual(events[0], ['cc', 'analogFold', 71, 99]);
});

