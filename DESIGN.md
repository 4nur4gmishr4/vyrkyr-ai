---
name: Vyrkyr AI Design System
description: Industrial obsidian, bone-white, and Signal Vermilion hexagonal execution cockpit powered by a reactive 3D Infinity Core.
colors:
  obsidian-canvas: "#0a0a0c"
  obsidian-surface: "#111115"
  obsidian-elevated: "#17171d"
  bone-white: "#f5f5f2"
  stone-secondary: "#b8b8b2"
  ash-muted: "#93938c"
  signal-vermilion: "#ff4500"
  status-ok: "#22c55e"
  status-warn: "#f59e0b"
  status-err: "#ef4444"
typography:
  display:
    fontFamily: "Schibsted Grotesk, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Schibsted Grotesk, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Schibsted Grotesk, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "0em"
  mono:
    fontFamily: "Azeret Mono, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0em"
rounded:
  none: "0px"
  chamfer-sm: "8px"
  chamfer-lg: "14px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "16px"
  lg: "24px"
components:
  button-signal:
    backgroundColor: "{colors.signal-vermilion}"
    textColor: "{colors.obsidian-canvas}"
    rounded: "{rounded.chamfer-sm}"
    padding: "0px 18px"
    height: "38px"
  button-ghost:
    backgroundColor: "{colors.obsidian-elevated}"
    textColor: "{colors.bone-white}"
    rounded: "{rounded.none}"
    padding: "0px 12px"
    height: "34px"
  input-token:
    backgroundColor: "{colors.obsidian-canvas}"
    textColor: "{colors.bone-white}"
    rounded: "{rounded.none}"
    padding: "0px 12px"
    height: "42px"
---

# Design System: Vyrkyr AI

## Overview

**Creative North Star: "The Precision Avionics Floor"**

Vyrkyr AI ("Worker") is an always-on autonomous execution cockpit designed around mechanical clarity rather than decorative AI theater. Surfaces step across strict monochrome obsidian values (`#0a0a0c` to `#17171d`), paired with crisp bone-white typography (`#f5f5f2`) and a solitary Signal Vermilion accent (`#ff4500`).

Every structural frame uses deliberate 6-point hexagonal chamfers and hairline borders so active state, routing latency, and human-takeover alerts read immediately at a glance. We explicitly reject gradient text, soft radial neon glows, pulsing status dots, nested card grids, and decorative eyebrow tags.

**Key Characteristics:**
- Monochrome obsidian and bone-white base with Signal Vermilion strictly scoped to execution actions, active phases, and the 3D Infinity pulse.
- Real-time 60fps Canvas 3D Hexagonal Infinity Core driven directly by execution phase (`IDLE`, `PLANNING`, `EXECUTING`, `BROWSING`, `TAKEOVER_REQUIRED`).
- Self-hosted variable typography (`Schibsted Grotesk` + `Azeret Mono`) with tabular numerals across all token counters and latency readouts.

## Colors

A strictly disciplined monochromatic field where Signal Vermilion carries primary execution intent and state telemetry sits in verified WCAG AA contrast pairs.

### Primary / Neutral
- **Signal Vermilion** (`#ff4500`): Primary execution button (`#0a0a0c` ink for 5.37:1 contrast), focus outline, active inspector tab indicator, and 3D Infinity energy wave.
- **Obsidian Canvas** (`#0a0a0c`): Base viewport background and code preview surface.
- **Obsidian Surface** (`#111115`): Top command bar, inspector rail, and composer interior.
- **Obsidian Elevated** (`#17171d`): Interactive controls, user prompt bubbles, and inline code chips.
- **Bone White** (`#f5f5f2`): Primary headings, body copy, and 3D Infinity wireframe strands.
- **Stone Secondary** (`#b8b8b2`): Descriptions, ledger labels, and secondary telemetry (`> 8:1` contrast).
- **Ash Muted** (`#93938c`): Input placeholders, metadata labels, and byte counts (`> 5.3:1` contrast).
- **Semantic Status** (`#22c55e` ok, `#f59e0b` takeover warning, `#ef4444` error/abort): Always paired with static hexagonal indicators and explicit text labels.

**The Single-Signal Rule.** Never spend Signal Vermilion (`#ff4500`) on ambient background glows, static cards, or multi-element decoration; reserve it exclusively for primary action triggers, focus states, and active telemetry pulses.

## Typography

**Display / Body / Label-Mono Fonts:** Self-hosted `Schibsted Grotesk` (variable 400–700) for UI hierarchy and prose, paired with `Azeret Mono` (variable 400–600) for tabular metrics, routes, and workspace files.

### Hierarchy
- **Display** (`700`, `1.75rem`, `1.15` line-height, `-0.03em` tracking): Empty-stage thesis headline (`text-wrap: balance`).
- **Title** (`700`, `1.125rem`, `1.2` line-height, `-0.02em` tracking): Topbar brand mark (`Vyrkyr AI`).
- **Body** (`400`, `0.9375rem`, `1.55` line-height, `60–78ch` measure): Execution timeline messages and composer input (`text-wrap: pretty`).
- **Mono Telemetry** (`500`, `0.75rem`, `1.4` line-height, `tabular-nums`): Token counters, latency, route chips, workspace file sizes.

## Layout

Centered single-column chat shell (`52px` top command bar over a centered `768px` max-width reading and composer column), flanked by a collapsible `256px` left conversation history rail and an optional `360px` (expandable to `52vw` for live browser screen takeover) right inspector drawer (`Screen`, `Files`, `Status`). Below `900px`, active drawers expand cleanly to full width without horizontal overflow.

## Elevation & Depth

No drop shadows or blurred glass. Depth is expressed strictly through three discrete obsidian luminance steps (`#0a0a0c` canvas, `#111115` surface, `#17171d` elevated) separated by `1px` structural borders (`#26262f` hairline, `#3c3c48` strong) and 2-layer chamfer wrappers.

## Shapes

All primary containers, the prompt composer, the 3D Core frame, and authentication gate share a 6-vertex hexagonal chamfer (`14px` diagonal cut on major panels, `8px` cut on action buttons and phase pills), paired with regular 6-vertex hexagonal status markers (`polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)`).

## Components

- **Primary Send Trigger:** `36px × 36px` chamfered `8px` hexagonal button, `#ff4500` fill with `#0a0a0c` icon (`#ff5c1f` hover), shifting to `#17171d` fill with `#93938c` icon when disabled.
- **Hexagonal Composer:** Centered `768px` max-width two-layer `14px` chamfer shell (`#3c3c48` hairline resting border transitioning to `#ff4500` on `:focus-within`).
- **3D Hex-Infinity Core:** Interactive `<canvas>` lemniscate twin-strand lattice with hexagonal cross-ribs and Signal Vermilion pulse modulated by worker phase; centered on new-chat empty state and available in the `Screen` drawer; honors `prefers-reduced-motion`.

## Do's and Don'ts

### Do:
- **Do** use two-layer chamfer wrappers (`padding: 1px` outer shell + inner clipped panel) so hexagonal corner cuts retain continuous `1px` borders.
- **Do** pair every color status indicator with explicit state text and `tabular-nums` alignment.
- **Do** maintain at least `12px` minimum font size across all UI telemetry and controls.

### Don't:
- **Don't** introduce gradient text, `box-shadow` neon halos, pulsing dots, or dotted background grids.
- **Don't** place white text on `#ff4500` small buttons (use `#0a0a0c` obsidian ink to maintain `>= 4.5:1` WCAG AA contrast).
- **Don't** nest card containers inside cards; separate list items with hairline `1px` horizontal rules.
