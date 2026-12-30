# VERDANT Φ-1 — Solarpunk Hybrid Synthesizer

A high-fidelity, zero-dependency Web Audio (`AudioWorklet`) hybrid synthesizer combining **Virtual-Analog circuit modelling**, **vintage Chiptune sound chip emulation**, **Physical Modelling waveguides & 8-mode modal resonators**, and **stereo micro-sound Granular Synthesis**—coupled via a **6-way audio-rate Crossover Matrix** with automatic **Alesis VI49** Web MIDI support.

▶ **Play Live (with USB Web MIDI in Chrome / Edge):** `https://nathanscott7.github.io/verdant-phi1-synth/`

## Synthesis Engines

- **I · Analog Circuit** (`src/dsp/analog.js`): PolyBLEP / PolyBLAMP band-limited VCO, CMOS `÷2` sub-octave divider, thermal pitch drift, Buchla diode wavefolder, and **2× oversampled Zero-Delay Feedback (TPT)** filters (**Moog 24dB Ladder**, **MS-20 Sallen-Key**, **Oberheim SEM 12dB LP/BP**).
- **II · Chiptune Circuit** (`src/dsp/chip.js`): Hardware-modeled **NES Ricoh 2A03** (4-step duty pulse, 4-bit 32-step triangle, 15-bit white/metallic LFSR noise), **C64 MOS 6581 SID** (24-bit accumulator, NMOS combined bitwise waveforms, XOR Ring Mod & Hard Sync), **Genesis YM2612 FM** (2-op FM with 2-sample feedback & 9-bit ladder DAC), and **Game Boy DMG-01** (32-sample 4-bit Wave RAM).
- **III · Physical Model** (`src/dsp/physical.js`): Thiran-tuned Karplus-Strong **Plucked String**, Helmholtz stick-slip **Bowed String**, nonlinear **Bamboo Reed Bore**, and 8-mode coupled modal banks (**Wooden Marimba**, **Ceramic Glass Bell**, **Botanical Drum**).
- **IV · Granular Cloud & Space** (`src/dsp/granular.js`, `src/dsp/effects.js`): 2.5-second stereo circular buffer with **Freeze**, up to 32 Cubic Hermite pitch-shifted micro-grains, Lydian/Fifths/Octaves shimmer, **Organic Lorenz Chaos LFO**, **BBD Stereo Chorus**, and **Botanical 4×4 Hadamard FDN Reverb**.
- **Audio-Rate Crossover Matrix** (`src/dsp/voice.js`): `Chip → Phys Exciter`, `Analog → Phys Exciter`, `Phys → Analog VCF/FM`, `Phys → Chip Circuit Bend`, `Analog → Chip DAC Quantizer`, and `Granular → Phys Re-Injection`.

## Automatic Alesis VI49 MIDI Mapping

Open the GitHub Pages URL in **Chrome, Edge, Brave, or Opera**, allow MIDI access when prompted, and plug in your **Alesis VI49**:

| Control | Factory MIDI | Mapping |
| :--- | :--- | :--- |
| **49 Keys + Wheels + Pressure** | Ch 1 Notes, Pitch Bend, `CC 1`, Aftertouch, `CC 64` | 6-voice velocity polyphony, ±2st pitch bend, Mod Wheel vibrato/filter sweep, Aftertouch filter/physical expression, Sustain pedal |
| **12 Knobs (Bank A)** | `CC 20` – `CC 31` | Cutoff, Resonance, Drive, Chip Wave, Chip Mod, Phys Damp, Phys Stiff, `Chip→Phys`, `Phys→VCF`, `Phys→Bend`, Gran Mix, Reverb |
| **12 Knobs (Bank B)** | `CC 20` – `CC 31` | Analog/Chip/Phys Levels, DAC Bits, Chip Clock, Pluck Pos, Resonance, `Anlg→Phys`, `Gran→Phys`, Density, Grain ms, Shimmer |
| **16 Velocity Pads** | Notes `36`–`51` (`Ch 10` / `Ch 2`, or switch *Pad Ch* to *Any*) | 3 switchable modes: **Chords + Macros** (`Cmaj9`–`C Lyd+` + 4 quick presets + Freeze/Pollinate/Seq/Bank), **12 Presets + 4**, or **Lydian 16-Pad** |
| **Switches & Transport** | `CC 48`–`59`, `CC 80`–`83`, `CC 114`–`119` & MMC | Direct Presets 1–12, Bank/Mode toggles, Play/Stop Seed Phrase, Prev/Next Preset, Freeze, Cross-Pollinate |
| **MIDI Learn** | Any CC | Click **MIDI Learn** → click any synth knob → turn any physical VI49 knob |

## Standalone macOS App

Download the native macOS installers from **[GitHub Releases](https://github.com/nathanscott7/verdant-phi1-synth/releases/latest)**:
- **Apple Silicon (M1–M4):** `VERDANT-Phi-1-1.0.1-arm64.dmg` (or `.zip`)
- **Intel Mac:** `VERDANT-Phi-1-1.0.1-x64.dmg` (or `.zip`)

The macOS app bundles Chromium + Electron with an internal loopback secure origin, automatically granting **Web MIDI & SysEx permissions** (no browser prompts for your Alesis VI49), keeping audio/sequencer running when unfocused, and adding native macOS menu shortcuts (`⌘P` Power On, `⌘Enter` Seed Phrase, `⌘[`/`⌘]` Presets, `⌘⇧K` Cross-Pollinate, `⌘⇧F` Freeze, `⌘.` Panic, `⌘M` VI49 Deck, `⌘B` Bank A/B, `⌘L` MIDI Learn).

> **First launch ("damaged" warning):** Because these builds are ad-hoc signed without a paid Apple Developer ID notarization certificate, macOS adds a download quarantine flag. Drag **VERDANT Phi-1.app** to **Applications**, then run once in Terminal:
> ```bash
> xattr -cr "/Applications/VERDANT Phi-1.app"
> ```

## Local Development & Tests

```bash
npm test   # Run automated DSP & Alesis VI49 MIDI verification tests
npm run build
npm run dev

# Run the Electron desktop app locally
cd electron && npm install && npm start
```
