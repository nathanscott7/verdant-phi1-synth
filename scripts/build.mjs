/**
 * Zero-dependency bundler for VERDANT Φ-1.
 * Compiles modular ES DSP + UI files into a single self-contained HTML application.
 * Shares a single copy of the DSP engine between:
 *  - Real-time AudioWorkletProcessor (serialized via buildVerdantDsp.toString() into a Blob)
 *  - Main-thread ScriptProcessorNode fallback (invoked directly if CSP blocks blob: workers)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readSrc(rel) {
  return fs.readFileSync(path.join(rootDir, rel), 'utf8');
}

function stripModuleSyntax(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(?=(class|function|const|let|var)\b)/gm, '');
}

const dspFiles = [
  'src/dsp/math.js',
  'src/dsp/analog.js',
  'src/dsp/chip.js',
  'src/dsp/physical.js',
  'src/dsp/granular.js',
  'src/dsp/effects.js',
  'src/dsp/voice.js',
  'src/dsp/engine.js',
];

const dspBundle = dspFiles
  .map(f => `// ---- ${f} ----\n${stripModuleSyntax(readSrc(f))}`)
  .join('\n\n');

const workletTail = `
const { VerdantEngine } = buildVerdantDsp();
class VerdantPhi1Processor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new VerdantEngine(sampleRate, 6);
    this.frameCounter = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === 'noteOn') this.engine.noteOn(m.note, m.velocity);
      else if (m.type === 'noteOff') this.engine.noteOff(m.note);
      else if (m.type === 'setParam') this.engine.setParam(m.key, m.value);
      else if (m.type === 'setParams') this.engine.setParams(m.patch);
      else if (m.type === 'setSustain') this.engine.setSustain(m.down);
      else if (m.type === 'allNotesOff') this.engine.allNotesOff();
      else if (m.type === 'panic') this.engine.panic();
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length < 2) return true;
    const outL = out[0];
    const outR = out[1];
    this.engine.processBlock(outL, outR, outL.length);
    this.frameCounter++;
    if (this.frameCounter >= 12) {
      this.frameCounter = 0;
      this.port.postMessage({ type: 'telemetry', payload: this.engine.getTelemetry() });
    }
    return true;
  }
}
registerProcessor('verdant-phi1-processor', VerdantPhi1Processor);
`;

const presetsCode = stripModuleSyntax(readSrc('src/presets.js'));
const bridgeCode = stripModuleSyntax(readSrc('src/audio-bridge.js'));
const vi49Code = stripModuleSyntax(readSrc('src/midi-vi49.js'));
const appCode = stripModuleSyntax(readSrc('src/app.js'));
const stylesCss = readSrc('src/styles.css');

function escapeScript(str) {
  return str.replace(/<\/script/gi, '<\\/script');
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>VERDANT Φ-1 — Solarpunk Bio-Acoustic &amp; Circuit Hybrid Synthesizer</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 44 44'%3E%3Ccircle cx='22' cy='22' r='20' fill='%230d221b' stroke='%23c49743' stroke-width='2'/%3E%3Cpath d='M22 6 C28 14, 30 22, 22 38 C14 22, 16 14, 22 6 Z' fill='%234ee09b'/%3E%3Ccircle cx='22' cy='22' r='4' fill='%23efb948'/%3E%3C/svg%3E" />
  <meta name="description" content="High-fidelity Solarpunk hybrid synthesizer combining Physical Modelling, Granular Synthesis, Vintage Analog ZDF Circuits, and Chiptune Digital Sound Chips with audio-rate crossover coupling and automatic Alesis VI49 MIDI support." />
  <style>
${stylesCss}
  </style>
</head>
<body>
  <main id="app"></main>

  <script>
  (function () {
    'use strict';

    function buildVerdantDsp() {
${escapeScript(dspBundle)}
      return { VerdantEngine, DEFAULT_PARAMS };
    }

    const { VerdantEngine, DEFAULT_PARAMS } = buildVerdantDsp();
    const WORKLET_CODE = buildVerdantDsp.toString() + '\\n' + ${JSON.stringify(workletTail).replace(/<\/script/gi, '<\\/script')};

    function createFallbackEngine(sr, maxVoices) {
      return new VerdantEngine(sr, maxVoices);
    }

    ${escapeScript(presetsCode)}
    ${escapeScript(bridgeCode)}
    ${escapeScript(vi49Code)}
    ${escapeScript(appCode)}

    function bootVerdant() {
      try {
        initVerdantApp({
          DEFAULT_PARAMS,
          FACTORY_PRESETS,
          SynthAudioBridge,
          AlesisVi49Controller,
          VI49_KNOB_BANKS,
          VI49_PAD_NOTES,
          WORKLET_CODE,
          createFallbackEngine,
        });
      } catch (err) {
        var el = document.getElementById('app');
        if (el) {
          el.innerHTML = '<div style="padding:24px;font-family:monospace;color:#c85f3b;">VERDANT boot error: ' + String(err && err.stack || err) + '</div>';
        }
      }
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootVerdant);
    } else {
      bootVerdant();
    }
  })();
  </script>
</body>
</html>
`;

const distDir = path.join(rootDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, 'index.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
