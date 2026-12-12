/**
 * VERDANT Φ-1 — Interactive Solarpunk Synthesizer UI Controller
 * Expects globals or imports: DEFAULT_PARAMS, FACTORY_PRESETS, SynthAudioBridge, WORKLET_CODE, createFallbackEngine
 */

const CHIP_LABEL_MAP = {
  nes2a03: { a: 'Pulse Duty', b: 'Tri / LFSR' },
  sid6581: { a: 'NMOS Wave', b: 'Ring / Sync' },
  ym2612:  { a: 'FM Index',  b: 'FM Ratio' },
  dmg:     { a: 'Wave RAM',  b: 'Poly Grit' },
};

const SEED_PATTERNS = {
  lydian: {
    name: 'Lydian Canopy',
    steps: [60, 64, 66, 71, 67, 64, 74, 71, 62, 66, 69, 73, 67, 71, 76, 74],
    gate: 0.72,
    subdiv: 2, // 8th notes
  },
  glass: {
    name: 'Polyrhythmic Glass',
    steps: [60, 67, 72, 64, 71, 76, 62, 69, 74, 67, 74, 79],
    gate: 0.55,
    subdiv: 4, // 16th notes
  },
  chiparp: {
    name: 'Sunlit Chip Arp',
    steps: [48, 55, 60, 64, 67, 71, 72, 67, 64, 60, 55, 52, 57, 64, 69, 71],
    gate: 0.62,
    subdiv: 4,
  },
  chords: {
    name: 'Greenhouse Chords',
    chords: [
      [48, 55, 60, 64, 71],
      [50, 57, 62, 66, 69],
      [45, 52, 57, 60, 67],
      [53, 60, 64, 69, 71],
    ],
    gate: 0.88,
    subdiv: 0.5, // half-bar chords
  },
};

const KEYBOARD_MAP = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11,
  k: 12, o: 13, l: 14, p: 15, ';': 16, "'": 17,
};

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function formatKnobValue(val, cfg) {
  if (cfg.fmt) return cfg.fmt(val);
  if (cfg.unit === 'Hz') {
    if (val >= 1000) return `${(val / 1000).toFixed(2)}k`;
    if (val < 10) return `${val.toFixed(2)}Hz`;
    return `${Math.round(val)}Hz`;
  }
  if (cfg.unit === 'ms') return `${Math.round(val)}ms`;
  if (cfg.unit === 's') return val < 0.1 ? `${Math.round(val * 1000)}ms` : `${val.toFixed(2)}s`;
  if (cfg.unit === 'st') return `${val > 0 ? '+' : ''}${Math.round(val)}st`;
  if (cfg.unit === 'bit') return `${val.toFixed(1)}b`;
  if (cfg.unit === 'x') return `${val.toFixed(2)}x`;
  if (cfg.unit === '/s') return `${Math.round(val)}/s`;
  if (cfg.unit === '%') return `${Math.round(val * 100)}%`;
  return val.toFixed(2);
}

/**
 * Normalize parameter value <-> [0..1] supporting logarithmic curves for frequency/time knobs.
 */
function valueToNorm(val, cfg) {
  if (cfg.log) {
    const minL = Math.log(cfg.min);
    const maxL = Math.log(cfg.max);
    return Math.max(0, Math.min(1, (Math.log(Math.max(cfg.min, val)) - minL) / (maxL - minL)));
  }
  return Math.max(0, Math.min(1, (val - cfg.min) / (cfg.max - cfg.min)));
}

function normToValue(norm, cfg) {
  const n = Math.max(0, Math.min(1, norm));
  let v;
  if (cfg.log) {
    const minL = Math.log(cfg.min);
    const maxL = Math.log(cfg.max);
    v = Math.exp(minL + n * (maxL - minL));
  } else {
    v = cfg.min + n * (cfg.max - cfg.min);
  }
  if (cfg.step) v = Math.round(v / cfg.step) * cfg.step;
  return v;
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function initVerdantApp({ DEFAULT_PARAMS, FACTORY_PRESETS, SynthAudioBridge, AlesisVi49Controller, VI49_KNOB_BANKS, VI49_PAD_NOTES, WORKLET_CODE, createFallbackEngine }) {
  const state = {
    params: { ...FACTORY_PRESETS[0].params },
    presetIndex: 0,
    audioReady: false,
    vizMode: 'scope', // 'scope' | 'spectrum' | 'lissajous'
    theme: 'sunlit',  // 'sunlit' | 'dusk'
    octave: 3,        // C3 (48) .. C5 (72)
    sustain: false,
    seqPlaying: false,
    seqPattern: 'lydian',
    seqBpm: 112,
    seqStep: 0,
    seqTimer: null,
    seqActiveNotes: [],
    pressedNotes: new Set(),
    telemetry: null,
    midiLearnMode: false,
  };

  const bridge = new SynthAudioBridge(WORKLET_CODE, createFallbackEngine);
  const knobRegistry = new Map();
  const selectRegistry = new Map();
  let vi49 = null;

  // ---------------- DOM Scaffolding ----------------
  const root = document.getElementById('app');
  root.innerHTML = buildMarkup(FACTORY_PRESETS);

  const elPresetSelect = document.getElementById('preset-select');
  const elPresetDesc = document.getElementById('preset-desc');
  const elPresetCat = document.getElementById('preset-cat');
  const elAudioBanner = document.getElementById('audio-banner');
  const elAudioDot = document.getElementById('audio-dot');
  const elAudioStatus = document.getElementById('audio-status');
  const elMidiStatus = document.getElementById('midi-status');
  const elVoiceMeter = document.getElementById('voice-meter');
  const elFreezeBtn = document.getElementById('btn-freeze');
  const elSeqBtn = document.getElementById('btn-seq-play');
  const elSeqSelect = document.getElementById('seq-pattern');
  const elBpmSlider = document.getElementById('seq-bpm');
  const elBpmVal = document.getElementById('seq-bpm-val');
  const elSustainBtn = document.getElementById('btn-sustain');
  const elOctaveLabel = document.getElementById('octave-label');
  const elThemeBtn = document.getElementById('btn-theme');
  const elCanvas = document.getElementById('viz-canvas');
  const elVizHudLeft = document.getElementById('viz-hud-left');
  const elVizHudRight = document.getElementById('viz-hud-right');

  async function ensureAudio() {
    if (!state.audioReady) {
      const mode = await bridge.start(state.params);
      state.audioReady = true;
      elAudioBanner.classList.add('hidden');
      elAudioDot.classList.add('live');
      elAudioStatus.textContent = mode === 'worklet' ? 'AudioWorklet 48k' : 'DSP Active';
    } else if (bridge.ctx && bridge.ctx.state === 'suspended') {
      await bridge.ctx.resume();
    }
  }

  bridge.onTelemetry = (t) => {
    state.telemetry = t;
    if (elVoiceMeter) {
      elVoiceMeter.textContent = `${t.activeVoices}/6 Voices`;
    }
  };

  function setParam(key, value, fromUi = true) {
    state.params[key] = value;
    bridge.setParam(key, value);
    if (!fromUi && knobRegistry.has(key)) {
      knobRegistry.get(key).setValue(value);
    }
    if (!fromUi && selectRegistry.has(key)) {
      selectRegistry.get(key).value = String(value);
    }
    if (key.startsWith('x')) {
      updateCrossoverSvg();
    }
    if (key === 'chipModel') {
      updateChipKnobLabels(value);
    }
    if (key === 'granFreeze') {
      elFreezeBtn.classList.toggle('btn-freeze-active', !!value);
      elFreezeBtn.textContent = value ? '❄ Buffer Frozen' : '❄ Freeze Cloud';
    }
  }

  // ---------------- Tactile Rotary Knob Factory ----------------
  function mountKnob(container, cfg) {
    const wrap = document.createElement('div');
    wrap.className = `knob-wrap${cfg.compact ? ' compact' : ''}`;
    wrap.dataset.param = cfg.key;
    wrap.title = `${cfg.label} (Drag vertically, Shift for fine, Double-click to reset)`;

    const accent = cfg.accent || 'var(--accent-gold)';
    const id = `kb-${cfg.key}`;
    wrap.innerHTML = `
      <svg class="knob-svg" viewBox="0 0 56 56" aria-hidden="true">
        <defs>
          <radialGradient id="${id}-cap" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stop-color="var(--knob-body-1)" />
            <stop offset="100%" stop-color="var(--knob-body-2)" />
          </radialGradient>
        </defs>
        <path class="kb-track" d="${describeArc(28, 28, 22, -135, 135)}" fill="none" stroke="var(--knob-track)" stroke-width="3.6" stroke-linecap="round"/>
        <path class="kb-arc" d="" fill="none" stroke="${accent}" stroke-width="3.8" stroke-linecap="round"/>
        <circle cx="28" cy="28" r="16.5" fill="url(#${id}-cap)" stroke="var(--knob-ring)" stroke-width="1.3"/>
        <circle cx="28" cy="28" r="13.2" fill="none" stroke="rgba(198,145,44,0.22)" stroke-width="0.7" stroke-dasharray="2 2"/>
        <line class="kb-ptr" x1="28" y1="28" x2="28" y2="14" stroke="${accent}" stroke-width="2.4" stroke-linecap="round"/>
      </svg>
      <span class="knob-label">${cfg.label}</span>
      <span class="knob-val"></span>
    `;

    const arcEl = wrap.querySelector('.kb-arc');
    const ptrEl = wrap.querySelector('.kb-ptr');
    const valEl = wrap.querySelector('.knob-val');
    const lblEl = wrap.querySelector('.knob-label');

    let currentVal = state.params[cfg.key] ?? cfg.default ?? cfg.min;

    function render(v) {
      currentVal = v;
      const n = valueToNorm(v, cfg);
      const angle = -135 + n * 270;
      if (n > 0.004) {
        arcEl.setAttribute('d', describeArc(28, 28, 22, -135, angle));
      } else {
        arcEl.setAttribute('d', '');
      }
      const tip = polarToCartesian(28, 28, 13.5, angle);
      const inner = polarToCartesian(28, 28, 5.5, angle);
      ptrEl.setAttribute('x1', inner.x.toFixed(2));
      ptrEl.setAttribute('y1', inner.y.toFixed(2));
      ptrEl.setAttribute('x2', tip.x.toFixed(2));
      ptrEl.setAttribute('y2', tip.y.toFixed(2));
      valEl.textContent = formatKnobValue(v, cfg);
    }

    render(currentVal);

    let dragging = false;
    let startY = 0;
    let startNorm = 0;

    wrap.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      ensureAudio();
      if (state.midiLearnMode && vi49) {
        document.querySelectorAll('.knob-wrap.midi-learn-armed').forEach(el => el.classList.remove('midi-learn-armed'));
        wrap.classList.add('midi-learn-armed');
        vi49.startLearn(cfg.key);
        const actEl = document.getElementById('vi49-activity');
        if (actEl) actEl.textContent = `Turn VI49 knob to map → ${cfg.label}`;
        return;
      }
      dragging = true;
      startY = e.clientY;
      startNorm = valueToNorm(currentVal, cfg);
      wrap.classList.add('dragging');
      wrap.setPointerCapture(e.pointerId);
    });

    wrap.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const sensitivity = e.shiftKey ? 540 : 155;
      const delta = (startY - e.clientY) / sensitivity;
      const nextVal = normToValue(startNorm + delta, cfg);
      render(nextVal);
      setParam(cfg.key, nextVal, true);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      wrap.classList.remove('dragging');
      try { wrap.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    wrap.addEventListener('pointerup', endDrag);
    wrap.addEventListener('pointercancel', endDrag);

    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      ensureAudio();
      const step = (e.shiftKey ? 0.008 : 0.035) * (e.deltaY < 0 ? 1 : -1);
      const nextVal = normToValue(valueToNorm(currentVal, cfg) + step, cfg);
      render(nextVal);
      setParam(cfg.key, nextVal, true);
    }, { passive: false });

    wrap.addEventListener('dblclick', () => {
      const def = DEFAULT_PARAMS[cfg.key] ?? cfg.min;
      render(def);
      setParam(cfg.key, def, true);
    });

    container.appendChild(wrap);
    knobRegistry.set(cfg.key, {
      cfg,
      wrap,
      setValue: render,
      setLabel: (txt) => { lblEl.textContent = txt; },
    });
  }

  // ---------------- Populate All Module Knobs ----------------
  const CROSSOVER_KNOBS = [
    { key: 'xChipToPhys',   label: 'Chip → Phys',   min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)', compact: true },
    { key: 'xAnalogToPhys', label: 'Anlg → Phys',   min: 0, max: 1, unit: '%', accent: 'var(--accent-terracotta)', compact: true },
    { key: 'xPhysToVcf',    label: 'Phys → VCF/FM', min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)', compact: true },
    { key: 'xPhysToChip',   label: 'Phys → Bend',   min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald-bright)', compact: true },
    { key: 'xAnalogToChip', label: 'Anlg → DAC',    min: 0, max: 1, unit: '%', accent: 'var(--accent-copper)', compact: true },
    { key: 'xGranToPhys',   label: 'Gran → Phys',   min: 0, max: 1, unit: '%', accent: 'var(--accent-teal)', compact: true },
  ];
  const elCrossKnobs = document.getElementById('crossover-knobs');
  CROSSOVER_KNOBS.forEach(k => mountKnob(elCrossKnobs, k));

  const ANALOG_KNOBS = [
    { key: 'mixAnalog',    label: 'Level',     min: 0, max: 1, unit: '%', accent: 'var(--accent-terracotta)' },
    { key: 'filterCutoff', label: 'Cutoff',    min: 45, max: 14500, log: true, unit: 'Hz', accent: 'var(--accent-terracotta)' },
    { key: 'filterRes',    label: 'Resonance', min: 0, max: 0.96, unit: '%', accent: 'var(--accent-terracotta)' },
    { key: 'filterDrive',  label: 'Drive',     min: 0.6, max: 4.0, unit: 'x', accent: 'var(--accent-copper)' },
    { key: 'filterEnvAmt', label: 'Env → Cut', min: -0.9, max: 0.95, unit: '%', accent: 'var(--accent-copper)' },
    { key: 'analogFold',   label: 'Wavefold',  min: 0, max: 1, unit: '%', accent: 'var(--accent-terracotta)' },
    { key: 'analogSub',    label: 'Sub ÷2',    min: 0, max: 1, unit: '%', accent: 'var(--accent-terracotta)' },
    { key: 'analogPw',     label: 'Pulse W',   min: 0.08, max: 0.92, unit: '%', accent: 'var(--accent-terracotta)' },
    { key: 'analogDrift',  label: 'Drift',     min: 0, max: 1, unit: '%', accent: 'var(--accent-copper)' },
  ];
  const elAnalogKnobs = document.getElementById('analog-knobs');
  ANALOG_KNOBS.forEach(k => mountKnob(elAnalogKnobs, k));

  const CHIP_KNOBS = [
    { key: 'mixChip',    label: 'Level',      min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)' },
    { key: 'chipParamA', label: 'NMOS Wave',  min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)' },
    { key: 'chipParamB', label: 'Ring / Sync',min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)' },
    { key: 'chipBits',   label: 'DAC Bits',   min: 3.0, max: 12.0, step: 0.5, unit: 'bit', accent: 'var(--accent-copper)' },
    { key: 'chipClock',  label: 'Chip Clock', min: 0.08, max: 1.0, unit: '%', accent: 'var(--accent-copper)' },
  ];
  const elChipKnobs = document.getElementById('chip-knobs');
  CHIP_KNOBS.forEach(k => mountKnob(elChipKnobs, k));

  const PHYS_KNOBS = [
    { key: 'mixPhys',       label: 'Level',     min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'physDamping',   label: 'Damping',   min: 0.02, max: 0.94, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'physStiffness', label: 'Stiffness', min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'physPosition',  label: 'Pluck Pos', min: 0.06, max: 0.50, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'physExciter',   label: 'Mallet/Bow',min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'physSustain',   label: 'Resonance', min: 0.15, max: 0.98, unit: '%', accent: 'var(--accent-emerald)' },
  ];
  const elPhysKnobs = document.getElementById('phys-knobs');
  PHYS_KNOBS.forEach(k => mountKnob(elPhysKnobs, k));

  const GRAN_KNOBS = [
    { key: 'granMix',      label: 'Cloud Mix', min: 0, max: 1, unit: '%', accent: 'var(--accent-teal)' },
    { key: 'granDensity',  label: 'Density',   min: 2, max: 44, step: 1, unit: '/s', accent: 'var(--accent-teal)' },
    { key: 'granSize',     label: 'Grain ms',  min: 18, max: 340, log: true, unit: 'ms', accent: 'var(--accent-teal)' },
    { key: 'granPos',      label: 'Position',  min: 0.04, max: 0.92, unit: '%', accent: 'var(--accent-teal)' },
    { key: 'granSpray',    label: 'Spray',     min: 0, max: 0.85, unit: '%', accent: 'var(--accent-teal)' },
    { key: 'granPitch',    label: 'Pitch',     min: -12, max: 24, step: 1, unit: 'st', accent: 'var(--accent-gold)' },
    { key: 'granShimmer',  label: 'Shimmer',   min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)' },
    { key: 'granFeedback', label: 'Feedback',  min: 0, max: 0.78, unit: '%', accent: 'var(--accent-teal)' },
    { key: 'chorusMix',    label: 'BBD Chorus',min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)' },
    { key: 'reverbMix',    label: 'Greenhouse',min: 0, max: 0.85, unit: '%', accent: 'var(--accent-emerald)' },
  ];
  const elGranKnobs = document.getElementById('gran-knobs');
  GRAN_KNOBS.forEach(k => mountKnob(elGranKnobs, k));

  const AMP_KNOBS = [
    { key: 'envA', label: 'Attack',  min: 0.002, max: 2.0, log: true, unit: 's', accent: 'var(--accent-gold)', compact: true },
    { key: 'envD', label: 'Decay',   min: 0.02, max: 2.5, log: true, unit: 's', accent: 'var(--accent-gold)', compact: true },
    { key: 'envS', label: 'Sustain', min: 0, max: 1, unit: '%', accent: 'var(--accent-gold)', compact: true },
    { key: 'envR', label: 'Release', min: 0.02, max: 3.5, log: true, unit: 's', accent: 'var(--accent-gold)', compact: true },
    { key: 'modD', label: 'Mod Dec', min: 0.02, max: 2.0, log: true, unit: 's', accent: 'var(--accent-copper)', compact: true },
  ];
  const elAmpKnobs = document.getElementById('amp-knobs');
  AMP_KNOBS.forEach(k => mountKnob(elAmpKnobs, k));

  const LFO_KNOBS = [
    { key: 'lfoRate',  label: 'LFO Rate',  min: 0.08, max: 14, log: true, unit: 'Hz', accent: 'var(--accent-emerald)', compact: true },
    { key: 'lfoDepth', label: 'LFO Depth', min: 0, max: 1, unit: '%', accent: 'var(--accent-emerald)', compact: true },
    { key: 'glide',    label: 'Glide',     min: 0, max: 1, unit: '%', accent: 'var(--accent-teal)', compact: true },
  ];
  const elLfoKnobs = document.getElementById('lfo-knobs');
  LFO_KNOBS.forEach(k => mountKnob(elLfoKnobs, k));

  const MASTER_KNOBS = [
    { key: 'reverbSize',   label: 'Dome Size', min: 0.1, max: 0.96, unit: '%', accent: 'var(--accent-emerald)', compact: true },
    { key: 'masterVolume', label: 'Master Vol',min: 0, max: 1.0, unit: '%', accent: 'var(--accent-gold)', compact: true },
  ];
  const elMasterKnobs = document.getElementById('master-knobs');
  MASTER_KNOBS.forEach(k => mountKnob(elMasterKnobs, k));

  // ---------------- Bind Dropdown Selectors ----------------
  const SELECT_IDS = [
    ['sel-analog-wave', 'analogWave', false],
    ['sel-filter-model', 'filterModel', false],
    ['sel-chip-model', 'chipModel', false],
    ['sel-chip-oct', 'chipOctave', true],
    ['sel-phys-model', 'physModel', false],
    ['sel-phys-oct', 'physOctave', true],
    ['sel-gran-scale', 'granScale', false],
    ['sel-gran-win', 'granWindow', false],
    ['sel-lfo-shape', 'lfoShape', false],
    ['sel-lfo-target', 'lfoTarget', false],
  ];

  SELECT_IDS.forEach(([domId, paramKey, isNum]) => {
    const el = document.getElementById(domId);
    if (!el) return;
    selectRegistry.set(paramKey, el);
    el.addEventListener('change', () => {
      ensureAudio();
      const val = isNum ? Number(el.value) : el.value;
      setParam(paramKey, val, true);
    });
  });

  function updateChipKnobLabels(model) {
    const labels = CHIP_LABEL_MAP[model] || CHIP_LABEL_MAP.sid6581;
    const ka = knobRegistry.get('chipParamA');
    const kb = knobRegistry.get('chipParamB');
    if (ka) ka.setLabel(labels.a);
    if (kb) kb.setLabel(labels.b);
  }

  // ---------------- Presets & Cross-Pollinate Randomizer ----------------
  function loadPreset(index) {
    const idx = ((index % FACTORY_PRESETS.length) + FACTORY_PRESETS.length) % FACTORY_PRESETS.length;
    state.presetIndex = idx;
    const preset = FACTORY_PRESETS[idx];
    state.params = { ...preset.params };
    elPresetSelect.value = String(idx);
    elPresetCat.textContent = preset.category;
    elPresetDesc.textContent = preset.description;

    // Sync all UI controls
    for (const [k, ctrl] of knobRegistry.entries()) {
      if (state.params[k] !== undefined) ctrl.setValue(state.params[k]);
    }
    for (const [k, sel] of selectRegistry.entries()) {
      if (state.params[k] !== undefined) sel.value = String(state.params[k]);
    }
    updateChipKnobLabels(state.params.chipModel);
    elFreezeBtn.classList.toggle('btn-freeze-active', !!state.params.granFreeze);
    elFreezeBtn.textContent = state.params.granFreeze ? '❄ Buffer Frozen' : '❄ Freeze Cloud';
    updateCrossoverSvg();
    bridge.setParams(state.params);
  }

  elPresetSelect.addEventListener('change', () => {
    ensureAudio();
    loadPreset(Number(elPresetSelect.value));
  });
  document.getElementById('btn-prev-preset').addEventListener('click', () => {
    ensureAudio();
    loadPreset(state.presetIndex - 1);
  });
  document.getElementById('btn-next-preset').addEventListener('click', () => {
    ensureAudio();
    loadPreset(state.presetIndex + 1);
  });

  // Musical Hybrid Crossover Randomizer ("Cross-Pollinate")
  document.getElementById('btn-pollinate').addEventListener('click', () => {
    ensureAudio();
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const rand = (lo, hi) => lo + Math.random() * (hi - lo);

    const hybridPatch = {
      ...state.params,
      mixAnalog: rand(0.25, 0.82),
      mixChip: rand(0.22, 0.72),
      mixPhys: rand(0.45, 0.94),
      analogWave: pick(['saw', 'pulse', 'tri', 'saw_tri']),
      analogFold: rand(0.05, 0.55),
      analogSub: rand(0.1, 0.5),
      analogDrift: rand(0.18, 0.55),
      filterModel: pick(['ladder', 'sallenkey', 'sem', 'sem_bp']),
      filterCutoff: Math.exp(rand(Math.log(480), Math.log(5800))),
      filterRes: rand(0.18, 0.68),
      filterDrive: rand(1.1, 2.2),
      filterEnvAmt: rand(0.22, 0.72),
      chipModel: pick(['nes2a03', 'sid6581', 'ym2612', 'dmg']),
      chipParamA: rand(0.15, 0.88),
      chipParamB: rand(0.15, 0.75),
      chipBits: Math.round(rand(4.5, 9.5) * 2) / 2,
      chipClock: rand(0.55, 0.96),
      chipOctave: pick([-1, 0, 0, 1]),
      physModel: pick(['string', 'bowed', 'reed', 'marimba', 'glass', 'membrane']),
      physDamping: rand(0.14, 0.48),
      physStiffness: rand(0.15, 0.72),
      physPosition: rand(0.12, 0.42),
      physExciter: rand(0.45, 0.95),
      physSustain: rand(0.62, 0.90),
      // Emphasize crossover couplings!
      xChipToPhys: rand(0.25, 0.82),
      xAnalogToPhys: rand(0.15, 0.65),
      xPhysToVcf: rand(0.25, 0.78),
      xPhysToChip: rand(0.10, 0.68),
      xAnalogToChip: rand(0.05, 0.45),
      xGranToPhys: rand(0.08, 0.42),
      granMix: rand(0.20, 0.58),
      granFreeze: false,
      granDensity: Math.round(rand(10, 32)),
      granSize: Math.round(rand(65, 220)),
      granSpray: rand(0.15, 0.55),
      granPitch: pick([0, 0, 0, 12, -12]),
      granShimmer: rand(0.18, 0.62),
      granScale: pick(['lydian', 'fifths', 'octaves']),
      granFeedback: rand(0.15, 0.42),
      chorusMix: rand(0.15, 0.45),
      reverbMix: rand(0.22, 0.52),
      reverbSize: rand(0.48, 0.82),
    };

    state.params = hybridPatch;
    elPresetCat.textContent = 'Cross-Pollinated';
    elPresetDesc.textContent = `Fresh botanical hybrid: ${hybridPatch.chipModel.toUpperCase()} × ${hybridPatch.physModel} × ${hybridPatch.filterModel} VCF + ${hybridPatch.granScale} grains.`;
    for (const [k, ctrl] of knobRegistry.entries()) {
      if (state.params[k] !== undefined) ctrl.setValue(state.params[k]);
    }
    for (const [k, sel] of selectRegistry.entries()) {
      if (state.params[k] !== undefined) sel.value = String(state.params[k]);
    }
    updateChipKnobLabels(state.params.chipModel);
    updateCrossoverSvg();
    bridge.setParams(state.params);
  });

  // ---------------- Buttons & Toggles ----------------
  document.getElementById('btn-init-audio').addEventListener('click', () => ensureAudio());

  elFreezeBtn.addEventListener('click', () => {
    ensureAudio();
    setParam('granFreeze', !state.params.granFreeze, true);
  });

  elThemeBtn.addEventListener('click', () => {
    state.theme = state.theme === 'sunlit' ? 'dusk' : 'sunlit';
    if (state.theme === 'dusk') {
      document.documentElement.setAttribute('data-theme', 'dusk');
      elThemeBtn.textContent = '☀ Sunlit Day';
    } else {
      document.documentElement.removeAttribute('data-theme');
      elThemeBtn.textContent = '☾ Greenhouse Dusk';
    }
  });

  const latchedNotes = new Set();

  document.getElementById('btn-panic').addEventListener('click', () => {
    stopSequencer();
    state.pressedNotes.clear();
    latchedNotes.clear();
    document.querySelectorAll('.piano-keys .active').forEach(k => k.classList.remove('active'));
    bridge.panic();
  });

  elSustainBtn.addEventListener('click', () => {
    ensureAudio();
    state.sustain = !state.sustain;
    elSustainBtn.classList.toggle('btn-active', state.sustain);
    bridge.setSustain(state.sustain);
    if (!state.sustain) {
      for (const n of latchedNotes) {
        if (!state.pressedNotes.has(n)) highlightKey(n, false);
      }
      latchedNotes.clear();
    }
  });

  // ---------------- Botanical Seed Sequencer ----------------
  function stopSequencer() {
    state.seqPlaying = false;
    if (state.seqTimer) {
      clearTimeout(state.seqTimer);
      state.seqTimer = null;
    }
    state.seqActiveNotes.forEach(n => {
      bridge.noteOff(n);
      highlightKey(n, false);
    });
    state.seqActiveNotes = [];
    elSeqBtn.classList.remove('btn-active');
    elSeqBtn.textContent = '▶ Seed Phrase';
  }

  function tickSequencer() {
    if (!state.seqPlaying) return;
    const pat = SEED_PATTERNS[state.seqPattern] || SEED_PATTERNS.lydian;
    const stepMs = (60000 / state.seqBpm) / pat.subdiv;

    // Release previous step notes
    state.seqActiveNotes.forEach(n => {
      bridge.noteOff(n);
      highlightKey(n, false);
    });
    state.seqActiveNotes = [];

    const octShift = (state.octave - 3) * 12;
    let notesToPlay;
    if (pat.chords) {
      notesToPlay = pat.chords[state.seqStep % pat.chords.length].map(n => n + octShift);
    } else {
      notesToPlay = [pat.steps[state.seqStep % pat.steps.length] + octShift];
    }

    notesToPlay.forEach((n, idx) => {
      const vel = idx === 0 ? 0.86 : 0.72;
      bridge.noteOn(n, vel);
      highlightKey(n, true);
      state.seqActiveNotes.push(n);
    });

    // Gate off slightly before next step for musical articulation
    const gateMs = Math.max(40, stepMs * pat.gate);
    const notesSnapshot = [...notesToPlay];
    setTimeout(() => {
      if (!state.seqPlaying) return;
      notesSnapshot.forEach(n => {
        bridge.noteOff(n);
        highlightKey(n, false);
      });
    }, gateMs);

    state.seqStep++;
    state.seqTimer = setTimeout(tickSequencer, stepMs);
  }

  elSeqBtn.addEventListener('click', async () => {
    await ensureAudio();
    if (state.seqPlaying) {
      stopSequencer();
    } else {
      state.seqPlaying = true;
      state.seqStep = 0;
      elSeqBtn.classList.add('btn-active');
      elSeqBtn.textContent = '■ Stop Phrase';
      tickSequencer();
    }
  });

  elSeqSelect.addEventListener('change', () => {
    state.seqPattern = elSeqSelect.value;
    state.seqStep = 0;
  });

  elBpmSlider.addEventListener('input', () => {
    state.seqBpm = Number(elBpmSlider.value);
    elBpmVal.textContent = `${state.seqBpm} BPM`;
  });

  // ---------------- Interactive 2-Octave Keyboard ----------------
  const pianoEl = document.getElementById('piano-keys');
  const keyElements = new Map();

  function buildKeyboard() {
    pianoEl.innerHTML = '';
    keyElements.clear();
    const baseMidi = (state.octave + 1) * 12; // octave 3 => C3 = 48
    elOctaveLabel.textContent = `C${state.octave}–C${state.octave + 2}`;

    const whiteSemis = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17, 19, 21, 23, 24];
    const blackSpec = [
      { semi: 1, pos: 0.68 }, { semi: 3, pos: 1.72 },
      { semi: 6, pos: 3.68 }, { semi: 8, pos: 4.70 }, { semi: 10, pos: 5.74 },
      { semi: 13, pos: 7.68 }, { semi: 15, pos: 8.72 },
      { semi: 18, pos: 10.68 }, { semi: 20, pos: 11.70 }, { semi: 22, pos: 12.74 },
    ];
    const hintBySemi = {};
    for (const [k, s] of Object.entries(KEYBOARD_MAP)) {
      hintBySemi[s] = k.toUpperCase();
    }

    whiteSemis.forEach((semi) => {
      const midi = baseMidi + semi;
      const btn = document.createElement('div');
      btn.className = 'key-white';
      btn.dataset.midi = String(midi);
      const name = NOTE_NAMES[midi % 12];
      const oct = Math.floor(midi / 12) - 1;
      btn.innerHTML = `
        ${name === 'C' ? `<span class="key-note-name">C${oct}</span>` : ''}
        <span class="key-hint">${hintBySemi[semi] || ''}</span>
      `;
      pianoEl.appendChild(btn);
      keyElements.set(midi, btn);
    });

    const whiteCount = whiteSemis.length;
    blackSpec.forEach(({ semi, pos }) => {
      const midi = baseMidi + semi;
      const btn = document.createElement('div');
      btn.className = 'key-black';
      btn.dataset.midi = String(midi);
      const widthPct = (100 / whiteCount) * 0.62;
      const leftPct = (pos / whiteCount) * 100;
      btn.style.left = `${leftPct}%`;
      btn.style.width = `${widthPct}%`;
      btn.innerHTML = `<span class="key-hint">${hintBySemi[semi] || ''}</span>`;
      pianoEl.appendChild(btn);
      keyElements.set(midi, btn);
    });
  }

  function highlightKey(midi, on) {
    const el = keyElements.get(midi);
    if (el) el.classList.toggle('active', !!on);
  }

  let pointerDownOnPiano = false;
  let pointerActiveMidi = null;

  function pressNote(midi, velocity = 0.88) {
    ensureAudio();
    if (!state.pressedNotes.has(midi)) {
      state.pressedNotes.add(midi);
      bridge.noteOn(midi, velocity);
      highlightKey(midi, true);
    }
  }

  function releaseNote(midi) {
    if (state.pressedNotes.has(midi)) {
      state.pressedNotes.delete(midi);
      bridge.noteOff(midi);
      if (state.sustain) {
        latchedNotes.add(midi);
      } else {
        highlightKey(midi, false);
      }
    }
  }

  pianoEl.addEventListener('pointerdown', (e) => {
    const key = e.target.closest('[data-midi]');
    if (!key) return;
    e.preventDefault();
    pointerDownOnPiano = true;
    const midi = Number(key.dataset.midi);
    pointerActiveMidi = midi;
    pressNote(midi, 0.9);
  });

  pianoEl.addEventListener('pointermove', (e) => {
    if (!pointerDownOnPiano) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const key = target && target.closest('[data-midi]');
    if (!key) return;
    const midi = Number(key.dataset.midi);
    if (midi !== pointerActiveMidi) {
      if (pointerActiveMidi !== null) releaseNote(pointerActiveMidi);
      pointerActiveMidi = midi;
      pressNote(midi, 0.86);
    }
  });

  const endPianoDrag = () => {
    if (pointerActiveMidi !== null) {
      releaseNote(pointerActiveMidi);
      pointerActiveMidi = null;
    }
    pointerDownOnPiano = false;
  };
  window.addEventListener('pointerup', endPianoDrag);
  window.addEventListener('pointercancel', endPianoDrag);

  document.getElementById('btn-oct-down').addEventListener('click', () => {
    state.octave = Math.max(1, state.octave - 1);
    buildKeyboard();
  });
  document.getElementById('btn-oct-up').addEventListener('click', () => {
    state.octave = Math.min(5, state.octave + 1);
    buildKeyboard();
  });

  // Computer keyboard playing (A W S E D F T G Y H U J K O L P ; + Z/X octave)
  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    const k = e.key.toLowerCase();
    if (k === 'z') {
      state.octave = Math.max(1, state.octave - 1);
      buildKeyboard();
      return;
    }
    if (k === 'x') {
      state.octave = Math.min(5, state.octave + 1);
      buildKeyboard();
      return;
    }
    if (k === ' ') {
      e.preventDefault();
      elSeqBtn.click();
      return;
    }
    if (KEYBOARD_MAP[k] !== undefined) {
      const midi = (state.octave + 1) * 12 + KEYBOARD_MAP[k];
      pressNote(midi, 0.88);
    }
  });

  window.addEventListener('keyup', (e) => {
    const k = e.key.toLowerCase();
    if (KEYBOARD_MAP[k] !== undefined) {
      const midi = (state.octave + 1) * 12 + KEYBOARD_MAP[k];
      releaseNote(midi);
    }
  });

  // ---------------- Animated Crossover Conduit Diagram ----------------
  function updateCrossoverSvg() {
    const p = state.params;
    const conduits = [
      ['path-chip-phys',   p.xChipToPhys   ?? 0],
      ['path-analog-phys', p.xAnalogToPhys ?? 0],
      ['path-phys-vcf',    p.xPhysToVcf    ?? 0],
      ['path-phys-chip',   p.xPhysToChip   ?? 0],
      ['path-analog-chip', p.xAnalogToChip ?? 0],
      ['path-gran-phys',   p.xGranToPhys   ?? 0],
    ];
    for (const [id, val] of conduits) {
      const el = document.getElementById(id);
      if (!el) continue;
      const v = Math.max(0, Math.min(1, val));
      el.setAttribute('stroke-opacity', (0.12 + v * 0.88).toFixed(2));
      el.setAttribute('stroke-width', (1.1 + v * 3.4).toFixed(2));
      if (v > 0.04) {
        el.style.strokeDasharray = '6 5';
      } else {
        el.style.strokeDasharray = '2 6';
      }
    }
  }

  // ---------------- Real-Time Botanical Glass Visualizer ----------------
  document.querySelectorAll('[data-viz-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.vizMode = btn.dataset.vizMode;
      document.querySelectorAll('[data-viz-mode]').forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  let animPhase = 0;

  function drawVisualizer() {
    animPhase += 0.03;
    // Animate travelling energy dash offset on active crossover conduits
    document.querySelectorAll('.conduit-flow').forEach((path, i) => {
      path.style.strokeDashoffset = String(-animPhase * (18 + i * 3));
    });

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = elCanvas.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(180, Math.floor(rect.height));
    if (elCanvas.width !== w * dpr || elCanvas.height !== h * dpr) {
      elCanvas.width = w * dpr;
      elCanvas.height = h * dpr;
    }

    const ctx = elCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Botanical emerald glass backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0d231b');
    bg.addColorStop(1, '#071410');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle golden solar geometry reticle
    ctx.strokeStyle = 'rgba(218, 175, 78, 0.11)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h * 0.5);
    ctx.lineTo(w, h * 0.5);
    ctx.moveTo(w * 0.5, 0);
    ctx.lineTo(w * 0.5, h);
    ctx.stroke();

    const t = state.telemetry;
    const scopeL = t ? t.scopeL : null;
    const scopeR = t ? t.scopeR : null;

    if (state.vizMode === 'scope') {
      elVizHudLeft.textContent = 'STEREO OSCILLOSCOPE + POLLEN CLOUD';
      elVizHudRight.textContent = state.params.granFreeze ? '❄ BUFFER FROZEN' : `GRAINS: ${t && t.granular ? t.granular.grains.length : 0}`;

      // Top half: Stereo Dual-Trace Oscilloscope
      const scopeH = h * 0.54;
      const scopeMid = scopeH * 0.52;
      if (scopeL && scopeL.length > 0) {
        // Right channel ghost trace (sunlit gold)
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(239, 185, 72, 0.55)';
        ctx.lineWidth = 1.4;
        for (let i = 0; i < scopeR.length; i++) {
          const x = (i / (scopeR.length - 1)) * w;
          const y = scopeMid - scopeR[i] * (scopeH * 0.42);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();

        // Left channel primary chlorophyll glow trace
        ctx.beginPath();
        ctx.strokeStyle = '#58e8a3';
        ctx.lineWidth = 2.0;
        ctx.shadowColor = 'rgba(88, 232, 163, 0.55)';
        ctx.shadowBlur = 8;
        for (let i = 0; i < scopeL.length; i++) {
          const x = (i / (scopeL.length - 1)) * w;
          const y = scopeMid - scopeL[i] * (scopeH * 0.42);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
      } else {
        // Gentle idle breathing sine wave before audio starts
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(88, 232, 163, 0.35)';
        ctx.lineWidth = 1.5;
        for (let x = 0; x < w; x += 3) {
          const y = scopeMid + Math.sin(x * 0.025 + animPhase * 1.4) * 8 * Math.sin((x / w) * Math.PI);
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // Divider between scope and granular buffer
      const granTop = h * 0.56;
      const granH = h - granTop - 8;
      const granMid = granTop + granH * 0.5;
      ctx.strokeStyle = 'rgba(218, 175, 78, 0.22)';
      ctx.beginPath();
      ctx.moveTo(10, granTop);
      ctx.lineTo(w - 10, granTop);
      ctx.stroke();

      // Bottom half: Granular Circular Buffer Overview + Floating Pollen Grains
      const gran = t && t.granular;
      if (gran && gran.overview) {
        const bins = gran.overview.length;
        const barW = (w - 20) / bins;
        ctx.fillStyle = state.params.granFreeze ? 'rgba(239, 185, 72, 0.28)' : 'rgba(78, 224, 155, 0.22)';
        for (let i = 0; i < bins; i++) {
          const mag = Math.min(1, gran.overview[i] * 2.4);
          const bh = Math.max(2, mag * (granH * 0.82));
          ctx.fillRect(10 + i * barW, granMid - bh * 0.5, Math.max(1, barW - 0.8), bh);
        }

        // Write head needle
        const wx = 10 + gran.writeNorm * (w - 20);
        ctx.strokeStyle = state.params.granFreeze ? '#efb948' : 'rgba(232, 122, 86, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(wx, granTop + 3);
        ctx.lineTo(wx, granTop + granH - 2);
        ctx.stroke();

        // Active micro-grains rendered as glowing sunlit pollen orbs!
        for (const g of gran.grains) {
          const gx = 10 + g.pos * (w - 20);
          const env = Math.sin(g.age * Math.PI);
          const pitchOffset = Math.max(-1, Math.min(1, g.pitch / 16));
          const gy = granMid - pitchOffset * (granH * 0.36);
          const rad = 2.5 + env * 5.0;

          const grad = ctx.createRadialGradient(gx, gy, 0.5, gx, gy, rad * 1.9);
          const isShifted = Math.abs(g.pitch) > 0.5;
          grad.addColorStop(0, isShifted ? `rgba(247, 212, 114, ${0.95 * env})` : `rgba(110, 245, 180, ${0.9 * env})`);
          grad.addColorStop(1, 'rgba(247, 212, 114, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(gx, gy, rad * 1.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (state.vizMode === 'spectrum') {
      elVizHudLeft.textContent = 'HARMONIC SPECTRUM (REAL-TIME DFT)';
      elVizHudRight.textContent = `${state.params.filterModel.toUpperCase()} · ${Math.round(state.params.filterCutoff)}Hz`;

      if (scopeL && scopeL.length >= 128) {
        const N = scopeL.length;
        const bands = 42;
        const padX = 14;
        const barW = (w - padX * 2) / bands;

        for (let b = 0; b < bands; b++) {
          // Logarithmic bin mapping from bin 1..96
          const k = 1 + Math.pow(b / (bands - 1), 1.65) * 92;
          let re = 0, im = 0;
          const omega = (2 * Math.PI * k) / N;
          for (let n = 0; n < N; n += 2) {
            const win = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
            const s = (scopeL[n] + scopeR[n]) * 0.5 * win;
            re += s * Math.cos(omega * n);
            im -= s * Math.sin(omega * n);
          }
          const mag = Math.min(1.0, Math.hypot(re, im) / (N * 0.11));
          const bh = Math.max(3, Math.pow(mag, 0.72) * (h - 46));
          const x = padX + b * barW;
          const y = h - 14 - bh;

          const grad = ctx.createLinearGradient(0, y, 0, h - 14);
          grad.addColorStop(0, '#f2c14e');
          grad.addColorStop(0.55, '#4ee09b');
          grad.addColorStop(1, '#1e6e4d');
          ctx.fillStyle = grad;
          ctx.fillRect(x + 1, y, Math.max(2, barW - 2.5), bh);
        }
      }
    } else {
      // Lissajous Stereo Phase Vectorscope
      elVizHudLeft.textContent = 'LISSAJOUS STEREO FIELD';
      elVizHudRight.textContent = `PEAK L/R: ${t ? Math.round(t.peakL * 100) : 0}% / ${t ? Math.round(t.peakR * 100) : 0}%`;

      const cx = w * 0.5;
      const cy = h * 0.52;
      const rad = Math.min(w, h) * 0.39;

      // Concentric botanical compass rings
      ctx.strokeStyle = 'rgba(218, 175, 78, 0.14)';
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.55, 0, Math.PI * 2);
      ctx.stroke();

      if (scopeL && scopeR) {
        ctx.beginPath();
        ctx.strokeStyle = '#efb948';
        ctx.lineWidth = 1.8;
        ctx.shadowColor = 'rgba(239, 185, 72, 0.5)';
        ctx.shadowBlur = 7;
        for (let i = 0; i < scopeL.length; i++) {
          // Rotate 45 deg so mono appears vertical and stereo width blooms horizontally
          const mid = (scopeL[i] + scopeR[i]) * 0.707;
          const side = (scopeL[i] - scopeR[i]) * 0.707;
          const x = cx + side * rad * 1.1;
          const y = cy - mid * rad * 1.1;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }

    requestAnimationFrame(drawVisualizer);
  }

  // ---------------- Alesis VI49 Automatic Hardware Integration ----------------
  const elVi49Deck = document.getElementById('vi49-deck');
  const elVi49Toggle = document.getElementById('btn-vi49-toggle');
  const elVi49Dot = document.getElementById('vi49-dot');
  const elVi49Badge = document.getElementById('vi49-badge');
  const elVi49Act = document.getElementById('vi49-activity');
  const elVi49Pads = document.getElementById('vi49-pad-grid');
  const elVi49Knobs = document.getElementById('vi49-knob-strip');
  const elVi49BankBtn = document.getElementById('btn-vi49-bank');
  const elVi49LearnBtn = document.getElementById('btn-vi49-learn');
  const elVi49ResetBtn = document.getElementById('btn-vi49-reset');
  const elVi49PadMode = document.getElementById('sel-vi49-padmode');
  const elVi49PadCh = document.getElementById('sel-vi49-padch');
  const elVi49Pb = document.getElementById('vi49-pb');
  const elVi49Mod = document.getElementById('vi49-mod');
  const elVi49At = document.getElementById('vi49-at');

  const padEls = new Map();
  const kCellEls = new Map();

  function setMidiLearnMode(on) {
    state.midiLearnMode = !!on;
    if (elVi49LearnBtn) {
      elVi49LearnBtn.classList.toggle('btn-freeze-active', state.midiLearnMode);
      elVi49LearnBtn.textContent = state.midiLearnMode ? '● Click Any Knob...' : 'MIDI Learn';
    }
    document.querySelectorAll('.knob-wrap').forEach(el => {
      el.classList.toggle('midi-learn-target', state.midiLearnMode);
      if (!state.midiLearnMode) el.classList.remove('midi-learn-armed');
    });
    if (!state.midiLearnMode && vi49) vi49.cancelLearn();
  }

  function renderVi49Pads() {
    if (!elVi49Pads || !vi49) return;
    elVi49Pads.innerHTML = '';
    padEls.clear();
    const notes = VI49_PAD_NOTES || [48,49,50,51,44,45,46,47,40,41,42,43,36,37,38,39];
    notes.forEach((midiNote) => {
      const padIdx = midiNote - 36;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vi49-pad' + (padIdx >= 12 ? ' macro' : '');
      btn.dataset.pad = String(padIdx);
      btn.innerHTML = `<span class="vi49-pad-num">P${padIdx + 1} · N${midiNote}</span><span class="vi49-pad-lbl">${vi49.getPadLabel(padIdx)}</span>`;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        ensureAudio();
        vi49.triggerPad(padIdx, 0.9, true);
      });
      const rel = () => vi49.triggerPad(padIdx, 0, false);
      btn.addEventListener('pointerup', rel);
      btn.addEventListener('pointerleave', (e) => { if (e.buttons) rel(); });
      btn.addEventListener('pointercancel', rel);
      elVi49Pads.appendChild(btn);
      padEls.set(padIdx, btn);
    });
  }

  function renderVi49KnobMap() {
    if (!elVi49Knobs || !vi49 || !VI49_KNOB_BANKS) return;
    elVi49Knobs.innerHTML = '';
    kCellEls.clear();
    const bank = VI49_KNOB_BANKS[vi49.knobBank] || VI49_KNOB_BANKS.A;
    if (elVi49BankBtn) elVi49BankBtn.textContent = `Bank ${vi49.knobBank}`;
    bank.map.forEach((entry, idx) => {
      const customKey = vi49.customCcMap[entry.cc];
      const activeKey = customKey || entry.key;
      const reg = knobRegistry.get(activeKey);
      const norm = reg ? valueToNorm(state.params[activeKey] ?? reg.cfg.min, reg.cfg) : 0.5;
      const cell = document.createElement('div');
      cell.className = 'vi49-kcell';
      cell.innerHTML = `
        <div class="vi49-kcell-top"><span>K${idx + 1}</span><span>CC${entry.cc}${customKey ? '*' : ''}</span></div>
        <div class="vi49-kcell-name">${customKey ? activeKey : entry.label}</div>
        <div class="vi49-kbar"><div class="vi49-kbar-fill" style="width:${Math.round(norm * 100)}%"></div></div>
      `;
      elVi49Knobs.appendChild(cell);
      kCellEls.set(entry.cc, cell);
    });
  }

  function flashVi49Knob(cc, norm) {
    const cell = kCellEls.get(cc);
    if (!cell) return;
    const fill = cell.querySelector('.vi49-kbar-fill');
    if (fill) fill.style.width = `${Math.round(norm * 100)}%`;
    cell.classList.add('hit');
    clearTimeout(cell._t);
    cell._t = setTimeout(() => cell.classList.remove('hit'), 260);
  }

  if (AlesisVi49Controller) {
    vi49 = new AlesisVi49Controller({
      noteOn: (note, vel) => {
        ensureAudio();
        bridge.noteOn(note, vel);
        highlightKey(note, true);
      },
      noteOff: (note) => {
        bridge.noteOff(note);
        if (state.sustain) latchedNotes.add(note);
        else highlightKey(note, false);
      },
      setParamNorm: (key, norm, cc) => {
        ensureAudio();
        const reg = knobRegistry.get(key);
        if (reg) {
          const val = normToValue(norm, reg.cfg);
          setParam(key, val, false);
        } else {
          setParam(key, norm, false);
        }
        if (cc !== undefined) flashVi49Knob(cc, norm);
      },
      setParamRaw: (key, val) => {
        ensureAudio();
        setParam(key, val, true);
        if (key === 'pitchBend' && elVi49Pb) elVi49Pb.textContent = `PB ${(val * 2 >= 0 ? '+' : '')}${(val * 2).toFixed(1)}st`;
        if (key === 'modWheel' && elVi49Mod) elVi49Mod.textContent = `MOD ${Math.round(val * 100)}%`;
        if (key === 'aftertouch' && elVi49At) elVi49At.textContent = `AT ${Math.round(val * 100)}%`;
      },
      setSustain: (down) => {
        ensureAudio();
        state.sustain = !!down;
        elSustainBtn.classList.toggle('btn-active', state.sustain);
        bridge.setSustain(state.sustain);
        if (!state.sustain) {
          for (const n of latchedNotes) if (!state.pressedNotes.has(n)) highlightKey(n, false);
          latchedNotes.clear();
        }
      },
      loadPreset: (idx) => { ensureAudio(); loadPreset(idx); },
      prevPreset: () => { ensureAudio(); loadPreset(state.presetIndex - 1); },
      nextPreset: () => { ensureAudio(); loadPreset(state.presetIndex + 1); },
      toggleFreeze: () => { ensureAudio(); setParam('granFreeze', !state.params.granFreeze, false); },
      crossPollinate: () => { document.getElementById('btn-pollinate').click(); },
      toggleSeq: () => { elSeqBtn.click(); },
      panic: () => { document.getElementById('btn-panic').click(); },
      onStatus: (info) => {
        if (elMidiStatus) elMidiStatus.textContent = info.label;
        if (elVi49Badge) elVi49Badge.textContent = info.vi49Detected ? 'Alesis VI49 Auto-Mapped' : info.label;
        if (elVi49Dot) elVi49Dot.classList.toggle('live', info.count > 0);
        if (info.vi49Detected && elVi49Deck) elVi49Deck.classList.remove('collapsed');
      },
      onActivity: (txt) => {
        if (elVi49Act) elVi49Act.textContent = txt;
      },
      onPadState: (padIdx, isDown) => {
        const el = padEls.get(padIdx);
        if (el) el.classList.toggle('active', !!isDown);
      },
      onBankChange: () => { renderVi49KnobMap(); },
      onPadModeChange: (m) => {
        if (elVi49PadMode) elVi49PadMode.value = m;
        renderVi49Pads();
      },
      onLearnComplete: () => {
        setMidiLearnMode(false);
        renderVi49KnobMap();
      },
    });

    if (elVi49Toggle && elVi49Deck) {
      elVi49Toggle.addEventListener('click', () => {
        elVi49Deck.classList.toggle('collapsed');
        elVi49Toggle.textContent = elVi49Deck.classList.contains('collapsed') ? '▾ Expand Pads & Knobs' : '▴ Collapse';
      });
    }
    if (elVi49BankBtn) elVi49BankBtn.addEventListener('click', () => vi49.toggleKnobBank());
    if (elVi49LearnBtn) elVi49LearnBtn.addEventListener('click', () => setMidiLearnMode(!state.midiLearnMode));
    if (elVi49ResetBtn) elVi49ResetBtn.addEventListener('click', () => { vi49.clearCustomMappings(); renderVi49KnobMap(); if (elVi49Act) elVi49Act.textContent = 'Reset to VI49 factory CC20–31'; });
    if (elVi49PadMode) elVi49PadMode.addEventListener('change', () => { vi49.setPadMode(elVi49PadMode.value); renderVi49Pads(); });
    if (elVi49PadCh) elVi49PadCh.addEventListener('change', () => { vi49.setPadChannel(elVi49PadCh.value); });

    renderVi49Pads();
    renderVi49KnobMap();
    vi49.init();
  }

  // ---------------- Boot ----------------
  buildKeyboard();
  loadPreset(0);
  if (vi49) renderVi49KnobMap();
  requestAnimationFrame(drawVisualizer);
}

function buildMarkup(presets) {
  const presetOpts = presets.map((p, i) => `<option value="${i}">${i + 1}. ${p.name}</option>`).join('');

  return `
  <div class="synth-shell">
    <header class="synth-header">
      <div class="brand-plate">
        <svg class="brand-emblem" viewBox="0 0 44 44" aria-hidden="true">
          <circle cx="22" cy="22" r="20" fill="none" stroke="var(--border-brass)" stroke-width="1.6"/>
          <circle cx="22" cy="22" r="15.5" fill="none" stroke="var(--accent-emerald)" stroke-width="1" stroke-dasharray="3 2.5"/>
          <path d="M22 6 C28 14, 30 22, 22 38 C14 22, 16 14, 22 6 Z" fill="rgba(43,122,87,0.22)" stroke="var(--accent-emerald)" stroke-width="1.5"/>
          <path d="M11 22 C17 17, 27 17, 33 22 C27 27, 17 27, 11 22 Z" fill="rgba(198,145,44,0.24)" stroke="var(--accent-gold)" stroke-width="1.4"/>
          <circle cx="22" cy="22" r="3.2" fill="var(--accent-gold)"/>
        </svg>
        <div>
          <h1 class="brand-title">VERDANT <span class="phi">Φ-1</span></h1>
          <div class="brand-sub">Bio-Acoustic · Circuit · Granular Hybrid Synthesizer</div>
        </div>
      </div>

      <div class="header-controls">
        <div class="preset-bar">
          <button id="btn-prev-preset" class="btn btn-icon" title="Previous Preset">◀</button>
          <select id="preset-select" class="preset-select" aria-label="Preset Selector">${presetOpts}</select>
          <button id="btn-next-preset" class="btn btn-icon" title="Next Preset">▶</button>
        </div>

        <button id="btn-pollinate" class="btn btn-amber" title="Generate a fresh Analog/Chip/Physical/Granular crossover patch">✦ Cross-Pollinate</button>
        <button id="btn-theme" class="btn" title="Switch Solarpunk Day / Dusk theme">☾ Greenhouse Dusk</button>

        <div class="status-pill">
          <span id="audio-dot" class="status-dot"></span>
          <span id="audio-status">Click Key / Play</span>
        </div>
        <div class="status-pill" id="voice-meter">0/6 Voices</div>
      </div>
    </header>

    <div id="audio-banner" class="audio-banner">
      <div>
        <strong>Sunlit Engine Ready:</strong> Click <em>Power On Audio</em>, press <strong>▶ Seed Phrase</strong> for an instant live demo, or play your computer keyboard (<code>A–K</code>, <code>Z/X</code> octave).
      </div>
      <button id="btn-init-audio" class="btn btn-primary">☀ Power On Audio</button>
    </div>

    <div class="preset-story">
      <div>
        <span id="preset-cat" class="preset-category">Chip × Physical</span>
        <span id="preset-desc"></span>
      </div>
      <div style="font-size:11px; color:var(--text-muted)">
        Tip: Drag any brass knob vertically (Shift = fine, Double-click = reset)
      </div>
    </div>

    <!-- HERO DECK: BOTANICAL GLASS VISUALIZER + CROSSOVER COUPLING MATRIX -->
    <section class="hero-deck">
      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-emerald)"></span>
            <h2 class="panel-title">Botanical Glass Scope</h2>
          </div>
          <div class="seg-group">
            <button class="seg-btn active" data-viz-mode="scope">Scope + Pollen</button>
            <button class="seg-btn" data-viz-mode="spectrum">Spectrum</button>
            <button class="seg-btn" data-viz-mode="lissajous">Phase</button>
          </div>
        </div>
        <div class="glass-display">
          <canvas id="viz-canvas"></canvas>
          <div class="glass-overlay-hud">
            <span id="viz-hud-left">STEREO OSCILLOSCOPE + POLLEN CLOUD</span>
            <span id="viz-hud-right">GRAINS: 0</span>
          </div>
        </div>
      </div>

      <div class="panel-card">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-gold)"></span>
            <h2 class="panel-title">Crossover Coupling Matrix</h2>
          </div>
          <span class="panel-subtitle">Audio-Rate Analog ↔ Chip ↔ Physical ↔ Granular</span>
        </div>

        <div class="crossover-stage">
          <div class="crossover-svg-box">
            <svg viewBox="0 0 460 112" aria-label="Audio-rate crossover signal flow diagram">
              <defs>
                <filter id="glow-soft" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="2.2" result="blur"/>
                  <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
                </filter>
              </defs>
              <!-- Decorative Art Nouveau Solar Rings -->
              <circle cx="230" cy="56" r="46" fill="none" stroke="rgba(218,175,78,0.12)" stroke-width="1"/>
              <circle cx="230" cy="56" r="30" fill="none" stroke="rgba(78,224,155,0.10)" stroke-width="1" stroke-dasharray="3 3"/>

              <!-- Animated Audio-Rate Coupling Conduits -->
              <!-- Analog -> Physical -->
              <path id="path-analog-phys" class="conduit-flow" d="M 92 34 Q 175 18 258 46" fill="none" stroke="#e87a56" stroke-width="2" filter="url(#glow-soft)"/>
              <!-- Chip -> Physical -->
              <path id="path-chip-phys" class="conduit-flow" d="M 92 80 Q 175 94 258 66" fill="none" stroke="#efb948" stroke-width="2.5" filter="url(#glow-soft)"/>
              <!-- Physical -> Analog VCF/FM -->
              <path id="path-phys-vcf" class="conduit-flow" d="M 258 42 Q 175 6 92 26" fill="none" stroke="#52e09d" stroke-width="2" filter="url(#glow-soft)"/>
              <!-- Physical -> Chip Circuit Bend -->
              <path id="path-phys-chip" class="conduit-flow" d="M 258 72 Q 175 106 92 86" fill="none" stroke="#7cf2bc" stroke-width="2" filter="url(#glow-soft)"/>
              <!-- Analog -> Chip DAC -->
              <path id="path-analog-chip" class="conduit-flow" d="M 64 46 C 48 56 48 58 64 68" fill="none" stroke="#d99457" stroke-width="2" filter="url(#glow-soft)"/>
              <!-- Granular -> Physical Re-inject -->
              <path id="path-gran-phys" class="conduit-flow" d="M 380 56 Q 338 24 300 48" fill="none" stroke="#53c8cc" stroke-width="2" filter="url(#glow-soft)"/>
              <!-- Forward Bus Physical -> Granular -->
              <path d="M 300 62 Q 338 82 380 62" fill="none" stroke="rgba(232,240,230,0.28)" stroke-width="1.4"/>

              <!-- Engine Nodes -->
              <g transform="translate(68, 30)">
                <rect x="-42" y="-14" width="84" height="28" rx="14" fill="#231814" stroke="#e87a56" stroke-width="1.6"/>
                <text x="0" y="4" text-anchor="middle" fill="#f7dfd4" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">ANALOG</text>
              </g>
              <g transform="translate(68, 82)">
                <rect x="-42" y="-14" width="84" height="28" rx="14" fill="#241e10" stroke="#efb948" stroke-width="1.6"/>
                <text x="0" y="4" text-anchor="middle" fill="#fae9c0" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">CHIPTUNE</text>
              </g>
              <g transform="translate(278, 56)">
                <rect x="-46" y="-17" width="92" height="34" rx="17" fill="#10271e" stroke="#4ee09b" stroke-width="1.8"/>
                <text x="0" y="4" text-anchor="middle" fill="#dcfbe9" font-size="11" font-weight="700" font-family="ui-monospace, monospace">PHYSICAL</text>
              </g>
              <g transform="translate(408, 56)">
                <rect x="-44" y="-15" width="88" height="30" rx="15" fill="#0f2528" stroke="#53c8cc" stroke-width="1.6"/>
                <text x="0" y="4" text-anchor="middle" fill="#d7f6f7" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">GRANULAR</text>
              </g>
            </svg>
          </div>
          <div id="crossover-knobs" class="crossover-knobs"></div>
        </div>
      </div>
    </section>

    <!-- FOUR-ENGINE SYNTHESIS WORKBENCH -->
    <section class="engines-grid">
      <!-- MODULE I: ANALOG CIRCUIT -->
      <article class="panel-card module-analog">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-terracotta)"></span>
            <h2 class="panel-title">I · Analog Circuit</h2>
          </div>
          <div class="module-toolbar">
            <select id="sel-analog-wave" class="mini-select" aria-label="Analog VCO Wave">
              <option value="saw">PolyBLEP Saw</option>
              <option value="pulse">Variable Pulse</option>
              <option value="tri">PolyBLAMP Tri</option>
              <option value="saw_tri">Saw + Pulse Hybrid</option>
            </select>
            <select id="sel-filter-model" class="mini-select" aria-label="Analog ZDF Filter">
              <option value="ladder">Moog 24dB Ladder</option>
              <option value="sallenkey">MS-20 Sallen-Key</option>
              <option value="sem">Oberheim SEM 12dB</option>
              <option value="sem_bp">SEM Bandpass</option>
            </select>
          </div>
        </div>
        <div id="analog-knobs" class="knob-row knob-row-5"></div>
      </article>

      <!-- MODULE II: CHIPTUNE DIGITAL CIRCUIT -->
      <article class="panel-card module-chip">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-gold)"></span>
            <h2 class="panel-title">II · Chiptune Circuit</h2>
          </div>
          <div class="module-toolbar">
            <select id="sel-chip-model" class="mini-select" aria-label="Chiptune Sound Chip">
              <option value="nes2a03">NES Ricoh 2A03</option>
              <option value="sid6581">C64 MOS 6581 SID</option>
              <option value="ym2612">Genesis YM2612 FM</option>
              <option value="dmg">Game Boy DMG-01</option>
            </select>
            <select id="sel-chip-oct" class="mini-select" aria-label="Chip Octave">
              <option value="-1">Oct -1</option>
              <option value="0" selected>Oct 0</option>
              <option value="1">Oct +1</option>
            </select>
          </div>
        </div>
        <div id="chip-knobs" class="knob-row knob-row-5"></div>
      </article>

      <!-- MODULE III: PHYSICAL MODELLING -->
      <article class="panel-card module-phys">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-emerald)"></span>
            <h2 class="panel-title">III · Physical Model</h2>
          </div>
          <div class="module-toolbar">
            <select id="sel-phys-model" class="mini-select" aria-label="Physical Resonator Model">
              <option value="string">Plucked String (Waveguide)</option>
              <option value="bowed">Bowed String (Helmholtz)</option>
              <option value="reed">Bamboo Reed Bore</option>
              <option value="marimba">Wooden Marimba (8-Mode)</option>
              <option value="glass">Ceramic Glass Bell (8-Mode)</option>
              <option value="membrane">Botanical Drum (Bessel)</option>
            </select>
            <select id="sel-phys-oct" class="mini-select" aria-label="Physical Octave">
              <option value="-1">Oct -1</option>
              <option value="0" selected>Oct 0</option>
              <option value="1">Oct +1</option>
            </select>
          </div>
        </div>
        <div id="phys-knobs" class="knob-row"></div>
      </article>

      <!-- MODULE IV: GRANULAR CLOUD & GREENHOUSE SPACE -->
      <article class="panel-card module-gran">
        <div class="panel-head">
          <div class="panel-title-wrap">
            <span class="module-badge" style="background:var(--accent-teal)"></span>
            <h2 class="panel-title">IV · Granular Cloud &amp; Space</h2>
          </div>
          <div class="module-toolbar">
            <button id="btn-freeze" class="btn" style="padding:4px 9px; font-size:11.5px;">❄ Freeze Cloud</button>
            <select id="sel-gran-scale" class="mini-select" aria-label="Granular Pitch Scale">
              <option value="lydian">Lydian Shimmer</option>
              <option value="fifths">Fifths</option>
              <option value="octaves">Octaves</option>
              <option value="free">Free Pitch</option>
            </select>
            <select id="sel-gran-win" class="mini-select" aria-label="Grain Window">
              <option value="hann">Hann</option>
              <option value="tukey">Tukey</option>
              <option value="gauss">Gaussian</option>
              <option value="perc">Perc Exp</option>
            </select>
          </div>
        </div>
        <div id="gran-knobs" class="knob-row knob-row-5"></div>
      </article>
    </section>

    <!-- ENVELOPES, ORGANIC CHAOS LFO & MASTER -->
    <section class="panel-card">
      <div class="mod-strip">
        <div class="sub-block">
          <div class="sub-block-head">
            <span>Amp &amp; Exciter Envelopes</span>
            <span style="color:var(--text-muted); font-weight:500;">RC Exponential</span>
          </div>
          <div id="amp-knobs" class="knob-row knob-row-5"></div>
        </div>

        <div class="sub-block">
          <div class="sub-block-head">
            <span>Organic LFO</span>
            <div style="display:flex; gap:5px;">
              <select id="sel-lfo-shape" class="mini-select" aria-label="Organic LFO Waveform" style="padding:2px 6px; font-size:10.5px;">
                <option value="chaos">Lorenz Chaos</option>
                <option value="sine">Sine</option>
                <option value="tri">Triangle</option>
                <option value="sh">Sample &amp; Hold</option>
              </select>
              <select id="sel-lfo-target" class="mini-select" aria-label="Organic LFO Target" style="padding:2px 6px; font-size:10.5px;">
                <option value="cutoff">→ Cutoff</option>
                <option value="pitch">→ Vibrato</option>
                <option value="chip">→ Chip Mix</option>
              </select>
            </div>
          </div>
          <div id="lfo-knobs" class="knob-row"></div>
        </div>

        <div class="sub-block">
          <div class="sub-block-head">
            <span>Greenhouse &amp; Master</span>
            <span style="color:var(--text-muted); font-weight:500;">Tape Limiter</span>
          </div>
          <div id="master-knobs" class="knob-row"></div>
        </div>
      </div>
    </section>

    <!-- ALESIS VI49 AUTOMATIC MIDI HARDWARE DECK -->
    <section id="vi49-deck" class="vi49-deck">
      <div class="vi49-head">
        <div class="panel-title-wrap">
          <span id="vi49-dot" class="status-dot"></span>
          <h2 class="panel-title" style="font-size:13px;">Alesis VI49 · Auto MIDI</h2>
          <span id="vi49-badge" class="status-pill" style="padding:3px 9px;">VI49 / MIDI Ready</span>
          <span id="vi49-activity" class="panel-subtitle" style="font-family:ui-monospace,monospace;">Knobs CC20–31 · Pads N36–51 · Keys + Transport</span>
        </div>
        <div class="perf-group">
          <button id="btn-vi49-bank" class="btn" style="padding:4px 9px; font-size:11.5px;" title="Toggle VI49 12-Knob Bank A / Bank B">Bank A</button>
          <select id="sel-vi49-padmode" class="mini-select" aria-label="VI49 Pad Mode">
            <option value="hybrid">Pads: Chords + Macros</option>
            <option value="presets">Pads: 12 Presets + 4</option>
            <option value="scale">Pads: Lydian 16-Pad</option>
          </select>
          <select id="sel-vi49-padch" class="mini-select" aria-label="VI49 Pad MIDI Channel">
            <option value="auto">Pad Ch: Auto (10/2)</option>
            <option value="all">Pad Ch: Any (N36–51)</option>
            <option value="ch10">Pad Ch: 10</option>
            <option value="ch2">Pad Ch: 2</option>
            <option value="ch1">Pad Ch: 1</option>
          </select>
          <button id="btn-vi49-learn" class="btn" style="padding:4px 9px; font-size:11.5px;">MIDI Learn</button>
          <button id="btn-vi49-reset" class="btn" style="padding:4px 8px; font-size:11px;" title="Reset custom learned CCs to VI49 defaults">Reset CCs</button>
          <button id="btn-vi49-toggle" class="btn" style="padding:4px 8px; font-size:11px;">▴ Collapse</button>
        </div>
      </div>

      <div class="vi49-body">
        <div>
          <div style="font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.08em; color:var(--text-muted); margin-bottom:6px;">16 Velocity Pads (Notes 36–51)</div>
          <div id="vi49-pad-grid" class="vi49-pad-grid"></div>
        </div>
        <div class="vi49-right">
          <div class="vi49-expr-row">
            <span style="font-weight:700; text-transform:uppercase; letter-spacing:0.08em; color:var(--text-muted); font-size:10.5px;">12 Rotary Knobs (Factory CC 20–31) · Switches CC 48–59 → Presets 1–12</span>
            <div class="vi49-expr-meters">
              <span id="vi49-pb">PB +0.0st</span>
              <span id="vi49-mod">MOD 0%</span>
              <span id="vi49-at">AT 0%</span>
            </div>
          </div>
          <div id="vi49-knob-strip" class="vi49-knob-strip"></div>
        </div>
      </div>
    </section>

    <!-- PERFORMANCE DECK & 2-OCTAVE KEYBOARD -->
    <section class="keyboard-deck">
      <div class="perf-toolbar">
        <div class="perf-group">
          <button id="btn-seq-play" class="btn btn-primary">▶ Seed Phrase</button>
          <select id="seq-pattern" class="mini-select" aria-label="Seed Sequencer Motif">
            <option value="lydian">Lydian Canopy</option>
            <option value="glass">Polyrhythmic Glass</option>
            <option value="chiparp">Sunlit Chip Arp</option>
            <option value="chords">Greenhouse Chords</option>
          </select>
          <input id="seq-bpm" class="bpm-slider" type="range" min="64" max="168" value="112" aria-label="Tempo BPM"/>
          <span id="seq-bpm-val" class="status-pill" style="padding:3px 8px;">112 BPM</span>
        </div>

        <div class="perf-group">
          <button id="btn-oct-down" class="btn btn-icon" title="Octave Down (Z)">− Oct</button>
          <span id="octave-label" class="status-pill" style="padding:4px 9px;">C3–C5</span>
          <button id="btn-oct-up" class="btn btn-icon" title="Octave Up (X)">+ Oct</button>
          <button id="btn-sustain" class="btn" title="Sustain Pedal Hold">Hold</button>
          <span id="midi-status" class="status-pill">MIDI Ready</span>
          <button id="btn-panic" class="btn btn-danger" title="All Notes Off & Clear Buffers">Panic</button>
        </div>
      </div>

      <div class="piano-scroll">
        <div id="piano-keys" class="piano-keys" role="group" aria-label="Interactive two-octave synthesizer keyboard"></div>
      </div>
    </section>
  </div>
  `;
}
