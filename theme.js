/*!
 * Palette/typography adapted from Microsoft Fluent UI's Teams themes.
 * Copyright (c) Microsoft Corporation. MIT License.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
 * of the Software, and to permit persons to whom the Software is furnished to do
 * so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
(() => {
  "use strict";
  // Canonical for panel, overlay and generated React CSS/adapter. Every value
  // copies Microsoft Fluent UI's Teams theme (@fluentui/tokens); the comment
  // after each key names the Fluent token it mirrors so drift can be checked
  // against the source. No remote fonts, component runtime, Teams DOM styling
  // reads, or transcript fields are needed.
  const font =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
  // Mode-independent scale: Fluent global tokens (fonts, spacings,
  // borderRadius, strokeWidths, durations, curves) plus the two Fluent control
  // heights the panel uses (medium 32px, large 40px).
  const scale = Object.freeze({
    "font-mono": 'Consolas, "Courier New", Courier, monospace', // fontFamilyMonospace
    "font-size-100": "10px", // fontSizeBase100 (caption2)
    "font-size-200": "12px", // fontSizeBase200 (caption1)
    "font-size-300": "14px", // fontSizeBase300 (body1)
    "font-size-400": "16px", // fontSizeBase400 (body2, subtitle2)
    "font-size-500": "20px", // fontSizeBase500 (subtitle1)
    "font-size-600": "24px", // fontSizeBase600 (title3)
    "line-height-100": "14px", // lineHeightBase100
    "line-height-200": "16px", // lineHeightBase200
    "line-height-300": "20px", // lineHeightBase300
    "line-height-400": "22px", // lineHeightBase400
    "line-height-500": "28px", // lineHeightBase500
    "line-height-600": "32px", // lineHeightBase600
    "space-xxs": "2px", // spacingHorizontalXXS
    "space-xs": "4px", // spacingHorizontalXS
    "space-s-nudge": "6px", // spacingHorizontalSNudge
    "space-s": "8px", // spacingHorizontalS
    "space-m-nudge": "10px", // spacingHorizontalMNudge
    "space-m": "12px", // spacingHorizontalM
    "space-l": "16px", // spacingHorizontalL
    "space-xl": "20px", // spacingHorizontalXL
    "space-xxl": "24px", // spacingHorizontalXXL
    "space-xxxl": "32px", // spacingHorizontalXXXL
    "radius-s": "2px", // borderRadiusSmall
    "radius-m": "4px", // borderRadiusMedium (controls, cards, menus)
    "radius-l": "6px", // borderRadiusLarge
    "radius-xl": "8px", // borderRadiusXLarge (dialogs)
    "radius-circular": "10000px", // borderRadiusCircular
    "stroke-thin": "1px", // strokeWidthThin
    "stroke-thick": "2px", // strokeWidthThick
    "duration-fast": "150ms", // durationFast
    "duration-normal": "200ms", // durationNormal
    "curve-ease": "cubic-bezier(0.33, 0, 0.67, 1)", // curveEasyEase
    "curve-decelerate": "cubic-bezier(0, 0, 0, 1)", // curveDecelerateMid
    // The owner chose macOS density on November 3, 2026 (docs/TEAMS_UI_PARITY.md):
    // 28px standard controls (Apple's desktop default) and 36px primary actions.
    "control-height": "28px", // standard Button/Input height
    "control-height-large": "36px", // primary Button height
  });
  const light = Object.freeze({
    bg: "#f5f5f5", // colorNeutralBackground3
    track: "#e6e6e6", // colorNeutralBackground6 (segmented control track)
    surface: "#ffffff", // colorNeutralBackground1
    elevated: "#fafafa", // colorNeutralBackground2
    "surface-hover": "#f5f5f5", // colorNeutralBackground1Hover
    "surface-pressed": "#e0e0e0", // colorNeutralBackground1Pressed
    "subtle-hover": "#f5f5f5", // colorSubtleBackgroundHover
    "subtle-pressed": "#e0e0e0", // colorSubtleBackgroundPressed
    fg: "#242424", // colorNeutralForeground1
    muted: "#424242", // colorNeutralForeground2
    subtle: "#616161", // colorNeutralForeground3
    "fg-disabled": "#bdbdbd", // colorNeutralForegroundDisabled
    "bg-disabled": "#f0f0f0", // colorNeutralBackgroundDisabled
    border: "#d1d1d1", // colorNeutralStroke1
    "border-hover": "#c7c7c7", // colorNeutralStroke1Hover
    "border-subtle": "#e0e0e0", // colorNeutralStroke2 (dividers)
    "border-strong": "#616161", // colorNeutralStrokeAccessible
    "border-disabled": "#e0e0e0", // colorNeutralStrokeDisabled
    accent: "#5b5fc7", // colorBrandBackground (brandTeams 80)
    "accent-hover": "#4f52b2", // colorBrandBackgroundHover (brandTeams 70)
    "accent-pressed": "#383966", // colorBrandBackgroundPressed (brandTeams 40)
    "accent-fg": "#ffffff", // colorNeutralForegroundOnBrand
    "accent-text": "#4f52b2", // colorBrandForegroundLink (brandTeams 70)
    "accent-soft": "#e8ebfa", // colorBrandBackground2 (brandTeams 160)
    "brand-stroke": "#5b5fc7", // colorCompoundBrandStroke (brandTeams 80)
    focus: "#000000", // colorStrokeFocus2
    "focus-inner": "#ffffff", // colorStrokeFocus1
    live: "#b10e1e",
    ok: "#0e700e",
    error: "#b10e1e",
    warning: "#8a3b12",
    "warning-bg": "#fff4ce",
    "avatar-fg": "#ffffff",
    "spk-0": "#6f52a2",
    "spk-1": "#006a84",
    "spk-2": "#964f25",
    "spk-3": "#326b35",
    "spk-4": "#4059a9",
    "spk-5": "#8c426d",
    // shadow2/4/8/16 from colorNeutralShadowAmbient 0.12 and ShadowKey 0.14
    "shadow-2": "0 0 2px rgb(0 0 0 / 0.12), 0 1px 2px rgb(0 0 0 / 0.14)",
    "shadow-4": "0 0 2px rgb(0 0 0 / 0.12), 0 2px 4px rgb(0 0 0 / 0.14)",
    "shadow-8": "0 0 2px rgb(0 0 0 / 0.12), 0 4px 8px rgb(0 0 0 / 0.14)",
    "shadow-16": "0 0 2px rgb(0 0 0 / 0.12), 0 8px 16px rgb(0 0 0 / 0.14)",
    shadow: "0 0 2px rgb(0 0 0 / 0.12), 0 8px 16px rgb(0 0 0 / 0.14)",
    backdrop: "rgb(0 0 0 / 0.4)",
  });
  const dark = Object.freeze({
    bg: "#1f1f1f", // colorNeutralBackground3
    track: "#141414", // colorNeutralBackground3 in teamsDark (segmented control track)
    surface: "#292929", // colorNeutralBackground1
    elevated: "#333333", // colorNeutralBackground6
    "surface-hover": "#3d3d3d", // colorNeutralBackground1Hover
    "surface-pressed": "#1f1f1f", // colorNeutralBackground1Pressed
    "subtle-hover": "#383838", // colorSubtleBackgroundHover
    "subtle-pressed": "#2e2e2e", // colorSubtleBackgroundPressed
    fg: "#ffffff", // colorNeutralForeground1
    muted: "#d6d6d6", // colorNeutralForeground2
    subtle: "#adadad", // colorNeutralForeground3
    "fg-disabled": "#5c5c5c", // colorNeutralForegroundDisabled
    "bg-disabled": "#141414", // colorNeutralBackgroundDisabled
    border: "#666666", // colorNeutralStroke1
    "border-hover": "#757575", // colorNeutralStroke1Hover
    "border-subtle": "#525252", // colorNeutralStroke2 (dividers)
    "border-strong": "#adadad", // colorNeutralStrokeAccessible
    "border-disabled": "#424242", // colorNeutralStrokeDisabled
    accent: "#4f52b2", // colorBrandBackground (brandTeams 70)
    "accent-hover": "#5b5fc7", // colorBrandBackgroundHover (brandTeams 80)
    "accent-pressed": "#383966", // colorBrandBackgroundPressed (brandTeams 40)
    "accent-fg": "#ffffff", // colorNeutralForegroundOnBrand
    // brandTeams 120. Fluent's link colour (brandTeams 100, #7f85f5) fails AA
    // on the elevated surface, so the next lighter ramp step is used.
    "accent-text": "#aab1fa",
    "accent-soft": "#2f2f4a", // colorBrandBackground2 (brandTeams 20)
    "brand-stroke": "#7579eb", // colorCompoundBrandStroke (brandTeams 90)
    focus: "#ffffff", // colorStrokeFocus2
    "focus-inner": "#000000", // colorStrokeFocus1
    live: "#ffb4ab",
    ok: "#9fd89f",
    error: "#ffb4ab",
    warning: "#f8b58b",
    "warning-bg": "#3d2e1c",
    "avatar-fg": "#242424",
    "spk-0": "#aaabe4",
    "spk-1": "#9dc6d8",
    "spk-2": "#edb69a",
    "spk-3": "#a9cca8",
    "spk-4": "#aab8ec",
    "spk-5": "#ddb1cf",
    // shadow2/4/8/16 from colorNeutralShadowAmbient 0.24 and ShadowKey 0.28
    "shadow-2": "0 0 2px rgb(0 0 0 / 0.24), 0 1px 2px rgb(0 0 0 / 0.28)",
    "shadow-4": "0 0 2px rgb(0 0 0 / 0.24), 0 2px 4px rgb(0 0 0 / 0.28)",
    "shadow-8": "0 0 2px rgb(0 0 0 / 0.24), 0 4px 8px rgb(0 0 0 / 0.28)",
    "shadow-16": "0 0 2px rgb(0 0 0 / 0.24), 0 8px 16px rgb(0 0 0 / 0.28)",
    shadow: "0 0 2px rgb(0 0 0 / 0.24), 0 8px 16px rgb(0 0 0 / 0.28)",
    backdrop: "rgb(0 0 0 / 0.6)",
  });

  /** @param {unknown} value @returns {"light"|"dark"|"system"} */
  function normalize(value) {
    return value === "light" || value === "dark" ? value : "system";
  }

  /** @param {"root"|"host"} scope */
  function css(scope = "root") {
    const root = scope === "host" ? ":host" : ":root";
    const select = (value) =>
      scope === "host"
        ? `:host([data-sm-theme="${value}"])`
        : `:root[data-sm-theme="${value}"]`;
    const system =
      scope === "host"
        ? ':host(:not([data-sm-theme="light"]):not([data-sm-theme="dark"]))'
        : ':root:not([data-sm-theme="light"]):not([data-sm-theme="dark"])';
    const vars = (tokens) =>
      Object.entries(tokens)
        .map(([key, value]) => `--${key}:${value};`)
        .join("");
    // The mode-independent scale is emitted once, on the base selector.
    const rule = (selector, colors, mode, base = {}) =>
      `${selector}{color-scheme:${mode};--font-body:${font};${vars(base)}${vars(colors)}}`;
    return `${rule(root, light, "light", scale)}\n@media(prefers-color-scheme:dark){${rule(system, dark, "dark")}}\n${rule(select("light"), light, "light")}\n${rule(select("dark"), dark, "dark")}\n`;
  }
  const api = Object.freeze({ light, dark, scale, font, normalize, css });
  /** @type {any} */ (globalThis).MinutesTheme = api;
})();
