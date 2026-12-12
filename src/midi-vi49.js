/**
 * Automatic Alesis VI49 Hardware MIDI Controller Engine
 * Factory default Alesis VI49 hardware layout:
 *  - 49 Semi-Weighted Keys (Ch 1 default) + Pitch Bend + Mod Wheel (CC 1) + Aftertouch + Sustain (CC 64)
 *  - 12 Assignable Knobs: CC 20 .. CC 31 (with Bank A Hybrid Performance & Bank B Sound Design + MIDI Learn)
 *  - 16 Velocity-Sensitive RGB Pads: Notes 36 .. 51 (4x4 bottom-to-top grid, typically Ch 10 or Ch 2)
 *  - 36 Assignable Switches: Row 1 CC 48..59, Row 2 CC 64..75 (on Ch 2), Row 3 CC 80..91
 *  - 6 Transport Buttons: CC 114 (Rec), 115 (Loop), 116 (Rew), 117 (FF), 118 (Stop), 119 (Play) + MMC SysEx
 */

export const VI49_KNOB_BANKS = {
  A: {
    name: 'Bank A · Hybrid Performance',
    map: [
      { cc: 20, key: 'filterCutoff',  label: 'Cutoff' },
      { cc: 21, key: 'filterRes',     label: 'Resonance' },
      { cc: 22, key: 'filterDrive',   label: 'Drive' },
      { cc: 23, key: 'chipParamA',    label: 'Chip Wave' },
      { cc: 24, key: 'chipParamB',    label: 'Chip Mod' },
      { cc: 25, key: 'physDamping',   label: 'Phys Damp' },
      { cc: 26, key: 'physStiffness', label: 'Phys Stiff' },
      { cc: 27, key: 'xChipToPhys',   label: 'Chip→Phys' },
      { cc: 28, key: 'xPhysToVcf',    label: 'Phys→VCF' },
      { cc: 29, key: 'xPhysToChip',   label: 'Phys→Bend' },
      { cc: 30, key: 'granMix',       label: 'Gran Mix' },
      { cc: 31, key: 'reverbMix',     label: 'Reverb' },
    ],
  },
  B: {
    name: 'Bank B · Sound Design & Cloud',
    map: [
      { cc: 20, key: 'mixAnalog',     label: 'Analog Lvl' },
      { cc: 21, key: 'mixChip',       label: 'Chip Lvl' },
      { cc: 22, key: 'mixPhys',       label: 'Phys Lvl' },
      { cc: 23, key: 'chipBits',      label: 'DAC Bits' },
      { cc: 24, key: 'chipClock',     label: 'Chip Clock' },
      { cc: 25, key: 'physPosition',  label: 'Pluck Pos' },
      { cc: 26, key: 'physSustain',   label: 'Resonance' },
      { cc: 27, key: 'xAnalogToPhys', label: 'Anlg→Phys' },
      { cc: 28, key: 'xGranToPhys',   label: 'Gran→Phys' },
      { cc: 29, key: 'granDensity',   label: 'Density' },
      { cc: 30, key: 'granSize',      label: 'Grain ms' },
      { cc: 31, key: 'granShimmer',   label: 'Shimmer' },
    ],
  },
};

// Standard GM fallback CCs for universal keyboards & VI49 custom slots
export const GM_CC_FALLBACK = {
  7:  'masterVolume',
  71: 'filterRes',
  74: 'filterCutoff',
  91: 'reverbMix',
  93: 'chorusMix',
};

// 16 Pads in visual 4x4 layout order (top row = Pads 13..16 / Notes 48..51, bottom row = Pads 1..4 / Notes 36..39)
export const VI49_PAD_NOTES = [
  48, 49, 50, 51,
  44, 45, 46, 47,
  40, 41, 42, 43,
  36, 37, 38, 39,
];

// Solarpunk C Lydian chords for Pads 1..8 (Notes 36..43) in 'hybrid' mode
export const VI49_HYBRID_CHORDS = [
  { label: 'Cmaj9',   notes: [48, 55, 60, 64, 71] },
  { label: 'D6/9',    notes: [50, 57, 62, 66, 69] },
  { label: 'Em9',     notes: [52, 59, 62, 67, 74] },
  { label: 'F#m7b5',  notes: [54, 60, 64, 69] },
  { label: 'Gmaj9',   notes: [55, 62, 66, 71, 74] },
  { label: 'Am11',    notes: [57, 64, 67, 72, 74] },
  { label: 'Bm7',     notes: [59, 66, 69, 74] },
  { label: 'C Lyd+',  notes: [60, 66, 67, 71, 76] },
];

// 16-Pad Playable Solarpunk C Lydian scale (Notes 36..51 -> C3..D5)
export const VI49_LYDIAN_SCALE = [
  48, 50, 52, 54,
  55, 57, 59, 60,
  62, 64, 66, 67,
  69, 71, 72, 74,
];

export class AlesisVi49Controller {
  constructor(handlers) {
    this.handlers = handlers; // { noteOn, noteOff, setParamNorm, setParamRaw, setSustain, loadPreset, prevPreset, nextPreset, toggleFreeze, crossPollinate, toggleSeq, panic, onStatus, onActivity, onPadState, onBankChange }
    this.access = null;
    this.vi49Detected = false;
    this.connectedDevices = [];
    this.knobBank = 'A';       // 'A' | 'B'
    this.padMode = 'hybrid';   // 'hybrid' | 'presets' | 'scale'
    this.padChannel = 'auto';  // 'auto' (Ch 10 & Ch 2) | 'all' (Any Ch Notes 36-51) | 'ch10' | 'ch2' | 'ch1'
    this.learnTarget = null;   // param key waiting for CC assignment
    this.customCcMap = this._loadCustomMap();
    this.activePadNotes = new Map(); // padIndex -> array of sounding MIDI notes
  }

  _loadCustomMap() {
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem('verdant_vi49_cc');
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  _saveCustomMap() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('verdant_vi49_cc', JSON.stringify(this.customCcMap));
      }
    } catch (_) {}
  }

  startLearn(paramKey) {
    this.learnTarget = paramKey;
  }

  cancelLearn() {
    this.learnTarget = null;
  }

  clearCustomMappings() {
    this.customCcMap = {};
    this._saveCustomMap();
  }

  setKnobBank(bank) {
    this.knobBank = bank === 'B' ? 'B' : 'A';
    if (this.handlers.onBankChange) this.handlers.onBankChange(this.knobBank);
  }

  toggleKnobBank() {
    this.setKnobBank(this.knobBank === 'A' ? 'B' : 'A');
  }

  setPadMode(mode) {
    // Release any currently sounding pad chords before switching mode
    for (const [idx] of this.activePadNotes.entries()) {
      this.triggerPad(idx, 0, false);
    }
    this.padMode = mode;
  }

  setPadChannel(chMode) {
    this.padChannel = chMode;
  }

  getPadLabel(padIdx) {
    // padIdx: 0..15 corresponding to Notes 36..51 (Pad 1 = 0 .. Pad 16 = 15)
    if (this.padMode === 'presets') {
      if (padIdx < 12) return `P${padIdx + 1}`;
      return ['Freeze', 'Pollinate', 'Seed Seq', 'Bank A/B'][padIdx - 12];
    }
    if (this.padMode === 'scale') {
      const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
      const n = VI49_LYDIAN_SCALE[padIdx];
      return `${names[n % 12]}${Math.floor(n / 12) - 1}`;
    }
    // 'hybrid'
    if (padIdx < 8) return VI49_HYBRID_CHORDS[padIdx].label;
    if (padIdx < 12) return ['Marimba', '2A03 Bow', 'YM Reed', 'Bent Harp'][padIdx - 8];
    return ['Freeze', 'Pollinate', 'Seed Seq', 'Bank A/B'][padIdx - 12];
  }

  async init() {
    if (typeof navigator === 'undefined' || !navigator.requestMIDIAccess) {
      this._emitStatus();
      return false;
    }
    try {
      // Request with sysex: false first (broadest browser permission without prompt failure),
      // transport CCs 114-119 work without sysex; if user browser allows sysex we still parse MMC when present.
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      const bindAll = () => {
        this.connectedDevices = [];
        this.vi49Detected = false;
        for (const input of this.access.inputs.values()) {
          if (input.state !== 'connected') continue;
          const name = input.name || 'MIDI Device';
          this.connectedDevices.push(name);
          if (/vi\s*49|alesis/i.test(name)) {
            this.vi49Detected = true;
          }
          input.onmidimessage = (ev) => this.handleMessage(ev.data, name);
        }
        this._emitStatus();
      };
      bindAll();
      this.access.onstatechange = bindAll;
      return true;
    } catch (_) {
      this._emitStatus();
      return false;
    }
  }

  _emitStatus() {
    if (!this.handlers.onStatus) return;
    const count = this.connectedDevices.length;
    this.handlers.onStatus({
      supported: typeof navigator !== 'undefined' && !!navigator.requestMIDIAccess,
      vi49Detected: this.vi49Detected,
      count,
      devices: [...this.connectedDevices],
      label: this.vi49Detected
        ? 'VI49 Connected'
        : (count > 0 ? `MIDI: ${this.connectedDevices[0].slice(0, 14)}` : 'VI49 / MIDI Ready'),
    });
  }

  _isPadChannel(ch) {
    if (this.padChannel === 'all') return true;
    if (this.padChannel === 'ch10') return ch === 9;
    if (this.padChannel === 'ch2') return ch === 1;
    if (this.padChannel === 'ch1') return ch === 0;
    // 'auto': Alesis VI49 factory pads are commonly Ch 10 (drum channel) or Ch 2
    return ch === 9 || ch === 1;
  }

  /**
   * Trigger a VI49 pad (0..15 for Pad 1..16) from hardware MIDI OR on-screen pad grid click!
   */
  triggerPad(padIdx, velocity, isDown) {
    if (padIdx < 0 || padIdx > 15) return;
    if (this.handlers.onPadState) this.handlers.onPadState(padIdx, isDown);

    const mode = this.padMode;
    if (isDown) {
      if (this.handlers.onActivity) {
        this.handlers.onActivity(`Pad ${padIdx + 1} · ${this.getPadLabel(padIdx)}`);
      }
      if (mode === 'presets') {
        if (padIdx < 12) this.handlers.loadPreset(padIdx);
        else if (padIdx === 12) this.handlers.toggleFreeze();
        else if (padIdx === 13) this.handlers.crossPollinate();
        else if (padIdx === 14) this.handlers.toggleSeq();
        else if (padIdx === 15) this.toggleKnobBank();
        return;
      }
      if (mode === 'scale') {
        const note = VI49_LYDIAN_SCALE[padIdx];
        this.activePadNotes.set(padIdx, [note]);
        this.handlers.noteOn(note, velocity);
        return;
      }
      // 'hybrid' mode
      if (padIdx < 8) {
        const notes = VI49_HYBRID_CHORDS[padIdx].notes;
        this.activePadNotes.set(padIdx, notes);
        notes.forEach((n, i) => this.handlers.noteOn(n, Math.max(0.25, velocity * (i === 0 ? 1.0 : 0.86))));
      } else if (padIdx < 12) {
        const quickPresetIdx = [0, 1, 2, 4][padIdx - 8];
        this.handlers.loadPreset(quickPresetIdx);
      } else if (padIdx === 12) {
        this.handlers.toggleFreeze();
      } else if (padIdx === 13) {
        this.handlers.crossPollinate();
      } else if (padIdx === 14) {
        this.handlers.toggleSeq();
      } else if (padIdx === 15) {
        this.toggleKnobBank();
      }
    } else {
      const sounding = this.activePadNotes.get(padIdx);
      if (sounding) {
        sounding.forEach(n => this.handlers.noteOff(n));
        this.activePadNotes.delete(padIdx);
      }
    }
  }

  /**
   * Process any incoming raw MIDI message byte array (Uint8Array or Array).
   */
  handleMessage(data, sourceName = 'MIDI') {
    if (!data || data.length < 2) return;
    const status = data[0];

    // MMC Transport SysEx (F0 7F <dev> 06 <cmd> F7)
    if (status === 0xF0 && data.length >= 5 && data[1] === 0x7F && data[3] === 0x06) {
      const mmc = data[4];
      if (mmc === 0x02) this.handlers.toggleSeq();
      else if (mmc === 0x01) this.handlers.panic();
      else if (mmc === 0x05) this.handlers.prevPreset();
      else if (mmc === 0x04) this.handlers.nextPreset();
      else if (mmc === 0x06) this.handlers.crossPollinate();
      if (this.handlers.onActivity) this.handlers.onActivity(`MMC Transport 0x0${mmc}`);
      return;
    }

    const cmd = status & 0xF0;
    const ch = status & 0x0F;
    const d1 = data[1];
    const d2 = data.length > 2 ? data[2] : 0;

    // 1) Note On / Note Off (Keys & Velocity Pads)
    if (cmd === 0x90 || cmd === 0x80) {
      const isDown = cmd === 0x90 && d2 > 0;
      const vel = Math.max(0.08, d2 / 127);

      if (d1 >= 36 && d1 <= 51 && this._isPadChannel(ch)) {
        this.triggerPad(d1 - 36, vel, isDown);
        return;
      }

      if (isDown) {
        this.handlers.noteOn(d1, vel);
        if (this.handlers.onActivity) {
          const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
          this.handlers.onActivity(`Key ${names[d1 % 12]}${Math.floor(d1 / 12) - 1} · vel ${d2}`);
        }
      } else {
        this.handlers.noteOff(d1);
      }
      return;
    }

    // 2) Pitch Bend (14-bit: ±2 semitones)
    if (cmd === 0xE0) {
      const val14 = ((d2 << 7) | d1) - 8192;
      const norm = Math.max(-1, Math.min(1, val14 / 8192));
      this.handlers.setParamRaw('pitchBend', norm);
      if (this.handlers.onActivity) this.handlers.onActivity(`Pitch Bend ${(norm * 2).toFixed(2)}st`);
      return;
    }

    // 3) Channel Aftertouch / Pressure
    if (cmd === 0xD0) {
      const norm = d1 / 127;
      this.handlers.setParamRaw('aftertouch', norm);
      if (this.handlers.onActivity) this.handlers.onActivity(`Aftertouch ${Math.round(norm * 100)}%`);
      return;
    }

    // 4) Control Change (Knobs, Mod Wheel, Sustain, Switches, Transport)
    if (cmd === 0xB0) {
      const norm = d2 / 127;

      // MIDI Learn capture
      if (this.learnTarget && d1 !== 64 && d1 !== 123) {
        this.customCcMap[d1] = this.learnTarget;
        this._saveCustomMap();
        const learnedKey = this.learnTarget;
        this.learnTarget = null;
        this.handlers.setParamNorm(learnedKey, norm, d1);
        if (this.handlers.onActivity) this.handlers.onActivity(`Learned CC${d1} → ${learnedKey}`);
        if (this.handlers.onLearnComplete) this.handlers.onLearnComplete(d1, learnedKey);
        return;
      }

      // Mod Wheel (CC #1)
      if (d1 === 1) {
        this.handlers.setParamRaw('modWheel', norm);
        if (this.handlers.onActivity) this.handlers.onActivity(`Mod Wheel ${Math.round(norm * 100)}%`);
        return;
      }

      // Sustain Pedal (CC #64 on Ch 1, or non-Ch2)
      if (d1 === 64 && ch !== 1) {
        this.handlers.setSustain(d2 >= 64);
        if (this.handlers.onActivity) this.handlers.onActivity(`Sustain ${d2 >= 64 ? 'ON' : 'OFF'}`);
        return;
      }

      // All Notes Off (CC #123)
      if (d1 === 123) {
        this.handlers.panic();
        return;
      }

      // Custom MIDI Learn override takes priority
      if (this.customCcMap[d1]) {
        const key = this.customCcMap[d1];
        this.handlers.setParamNorm(key, norm, d1);
        if (this.handlers.onActivity) this.handlers.onActivity(`CC${d1} → ${key} ${Math.round(norm * 100)}%`);
        return;
      }

      // Alesis VI49 12 Rotary Knobs (Factory Default CC #20 .. CC #31)
      if (d1 >= 20 && d1 <= 31) {
        const bank = VI49_KNOB_BANKS[this.knobBank] || VI49_KNOB_BANKS.A;
        const entry = bank.map[d1 - 20];
        if (entry) {
          this.handlers.setParamNorm(entry.key, norm, d1);
          if (this.handlers.onActivity) {
            this.handlers.onActivity(`K${d1 - 19} (CC${d1}) → ${entry.label} ${Math.round(norm * 100)}%`);
          }
        }
        return;
      }

      // Alesis VI49 6 Transport Buttons (CC #114 .. CC #119, trigger on press d2 >= 64)
      if (d1 >= 114 && d1 <= 119) {
        if (d2 >= 64) {
          if (d1 === 119) { this.handlers.toggleSeq(); this._act('Transport ▶ Play'); }
          else if (d1 === 118) { this.handlers.panic(); this._act('Transport ■ Stop'); }
          else if (d1 === 116) { this.handlers.prevPreset(); this._act('Transport ◀ Prev'); }
          else if (d1 === 117) { this.handlers.nextPreset(); this._act('Transport ▶ Next'); }
          else if (d1 === 115) { this.handlers.toggleFreeze(); this._act('Transport ❄ Freeze'); }
          else if (d1 === 114) { this.handlers.crossPollinate(); this._act('Transport ✦ Pollinate'); }
        }
        return;
      }

      // Alesis VI49 Row 1 Switches (CC #48 .. CC #59) -> Direct Factory Presets 1..12
      if (d1 >= 48 && d1 <= 59) {
        if (d2 >= 64) {
          const pIdx = d1 - 48;
          this.handlers.loadPreset(pIdx);
          this._act(`Switch ${pIdx + 1} → Preset ${pIdx + 1}`);
        }
        return;
      }

      // Alesis VI49 Row 3 Switches (CC #80 .. CC #83) -> Performance Toggles
      if (d1 >= 80 && d1 <= 83) {
        if (d2 >= 64) {
          if (d1 === 80) { this.toggleKnobBank(); this._act(`Knob Bank ${this.knobBank}`); }
          else if (d1 === 81) {
            const order = ['hybrid', 'presets', 'scale'];
            const next = order[(order.indexOf(this.padMode) + 1) % order.length];
            this.setPadMode(next);
            if (this.handlers.onPadModeChange) this.handlers.onPadModeChange(next);
            this._act(`Pad Mode: ${next}`);
          } else if (d1 === 82) { this.handlers.toggleFreeze(); this._act('Switch ❄ Freeze'); }
          else if (d1 === 83) { this.handlers.toggleSeq(); this._act('Switch ▶ Seed Seq'); }
        }
        return;
      }

      // General MIDI Standard CC Fallbacks (Cutoff CC74, Res CC71, Vol CC7, Rev CC91, Chorus CC93)
      if (GM_CC_FALLBACK[d1]) {
        const key = GM_CC_FALLBACK[d1];
        this.handlers.setParamNorm(key, norm, d1);
        this._act(`CC${d1} → ${key} ${Math.round(norm * 100)}%`);
      }
    }
  }

  _act(msg) {
    if (this.handlers.onActivity) this.handlers.onActivity(msg);
  }
}
