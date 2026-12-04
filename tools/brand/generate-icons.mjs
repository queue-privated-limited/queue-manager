#!/usr/bin/env node
/**
 * Regenerates every Queue Manager brand PNG from the master mark (QM-35).
 *
 *   node tools/brand/generate-icons.mjs
 *
 * Requires ImageMagick 7 (`magick`) on PATH. Set BRAND_FONT to a bold TTF path if
 * the default system font isn't found (used only for the store/social wordmark).
 * Outputs are committed, so this only needs re-running when the mark changes.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BRAND = join(ROOT, "brand");
const APP_ASSETS = join(ROOT, "apps/mobile/assets");
const WEB_PUBLIC = join(ROOT, "apps/mobile/public");

export const COLORS = { navy: "#0f172a", white: "#ffffff", teal: "#2dd4bf" };

/** Even-odd ring path (renders reliably in every SVG rasterizer, unlike stroked circles). */
function ring(cx, cy, ro, ri) {
  const circle = (r) => `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0 Z`;
  return `${circle(ro)} ${circle(ri)}`;
}

/**
 * Rounded "capsule" between two points (a thick line with round caps), as a filled path.
 * Used instead of stroked lines or rotated rects, which ImageMagick's SVG renderer drops.
 */
function capsule(x1, y1, x2, y2, r) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const nx = (-(y2 - y1) / len) * r;
  const ny = ((x2 - x1) / len) * r;
  const f = (n) => Number(n.toFixed(3));
  return `M ${f(x1 + nx)} ${f(y1 + ny)} L ${f(x2 + nx)} ${f(y2 + ny)} A ${r} ${r} 0 0 0 ${f(x2 - nx)} ${f(y2 - ny)} L ${f(x1 - nx)} ${f(y1 - ny)} A ${r} ${r} 0 0 0 ${f(x1 + nx)} ${f(y1 + ny)} Z`;
}

/**
 * The mark ("Q Clock", concept E): a "Q" whose ring is a clock face (wait time) and whose
 * tail is the Q's stroke. Drawn in a 100-unit box, scaled to 1024; its bounding box is
 * ~[18, 80], so translate(0.8) optically centres it.
 */
function mark({ mono = false } = {}) {
  const ringColor = COLORS.white;
  const accent = mono ? COLORS.white : COLORS.teal;
  return `<g transform="scale(10.24) translate(0.8 0.8)">
    <path d="${ring(45, 45, 26.75, 19.25)}" fill="${ringColor}" fill-rule="evenodd"/>
    <path d="${capsule(45, 45, 45, 31, 2.25)}" fill="${accent}"/>
    <path d="${capsule(45, 45, 54.5, 49.5, 2.25)}" fill="${COLORS.white}"/>
    <circle cx="45" cy="45" r="3.2" fill="${accent}"/>
    <path d="${capsule(62, 62, 77, 77, 4.5)}" fill="${accent}"/>
  </g>`;
}

/** Wraps the mark scaled about the centre of a 1024 canvas. */
function scaled(inner, scale) {
  return `<g transform="translate(512 512) scale(${scale}) translate(-512 -512)">${inner}</g>`;
}

function svg(body, { w = 1024, h = 1024, bg, radius = 0 } = {}) {
  const rect = bg ? `<rect width="${w}" height="${h}" rx="${radius}" fill="${bg}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${rect}${body}</svg>`;
}

function render(svgText, outPath, size, { opaque = false, quiet = false } = {}) {
  mkdirSync(dirname(outPath), { recursive: true });
  const src = join(tmpdir(), `qm-brand-${process.pid}-${Math.random().toString(36).slice(2)}.svg`);
  writeFileSync(src, svgText);
  const args = ["-background", opaque ? COLORS.navy : "none", "-density", "384", src, "-resize", size];
  if (opaque) args.push("-alpha", "remove", "-alpha", "off");
  args.push("-strip", `PNG32:${outPath}`);
  if (opaque) args[args.length - 1] = `PNG24:${outPath}`;
  execFileSync("magick", args, { stdio: "inherit" });
  if (!quiet) console.log(`  ${outPath.replace(`${ROOT}/`, "")} (${size})`);
}

function findFont() {
  const candidates = [
    process.env.BRAND_FONT,
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
  ].filter(Boolean);
  const font = candidates.find((f) => existsSync(f));
  if (!font) throw new Error("No bold font found; set BRAND_FONT=/path/to/Bold.ttf");
  return font;
}

/** Banner: mark on the left, wordmark + tagline on the right (Play feature graphic, social preview). */
function banner(outPath, w, h, tagline) {
  const markPng = join(tmpdir(), `qm-banner-mark-${process.pid}.png`);
  const markSize = Math.round(h * 0.62);
  render(svg(mark()), markPng, `${markSize}x${markSize}`, { quiet: true });
  const font = findFont();
  const left = Math.round(h * 0.17);
  const textX = left + markSize + Math.round(h * 0.1);
  execFileSync(
    "magick",
    [
      "-size", `${w}x${h}`, `xc:${COLORS.navy}`,
      markPng, "-geometry", `+${left}+${Math.round((h - markSize) / 2)}`, "-composite",
      "-font", font, "-fill", COLORS.white, "-pointsize", String(Math.round(h * 0.14)),
      "-annotate", `+${textX}+${Math.round(h * 0.5)}`, "Queue Manager",
      "-fill", COLORS.teal, "-pointsize", String(Math.round(h * 0.062)),
      "-annotate", `+${textX}+${Math.round(h * 0.64)}`, tagline,
      "-strip", `PNG24:${outPath}`,
    ],
    { stdio: "inherit" },
  );
  console.log(`  ${outPath.replace(`${ROOT}/`, "")} (${w}x${h})`);
}

console.log("Brand sources:");
mkdirSync(BRAND, { recursive: true });
writeFileSync(join(BRAND, "logo-mark.svg"), `${svg(mark())}\n`);
writeFileSync(join(BRAND, "logo-app-icon.svg"), `${svg(mark(), { bg: COLORS.navy, radius: 224 })}\n`);
console.log("  brand/logo-mark.svg, brand/logo-app-icon.svg");

console.log("App icons (apps/mobile/assets):");
// iOS/Android legacy icon: opaque, full-bleed square (the OS applies its own mask).
render(svg(scaled(mark(), 0.92), { bg: COLORS.navy }), join(APP_ASSETS, "icon.png"), "1024x1024", { opaque: true });
// Android adaptive icon: transparent foreground inside the ~66% safe zone; navy background set in app.json.
render(svg(scaled(mark(), 0.6)), join(APP_ASSETS, "adaptive-icon.png"), "1024x1024");
// Android 13+ themed icon: single-colour silhouette.
render(svg(scaled(mark({ mono: true }), 0.6)), join(APP_ASSETS, "monochrome-icon.png"), "1024x1024");
// Splash: transparent mark on the navy splash background (configured via expo-splash-screen).
render(svg(mark()), join(APP_ASSETS, "splash-icon.png"), "1024x1024");
// Web favicon source (Expo generates favicon.ico from it).
render(svg(scaled(mark(), 0.92), { bg: COLORS.navy, radius: 224 }), join(APP_ASSETS, "favicon.png"), "256x256");

console.log("Web (apps/mobile/public, served at the site root):");
// iPhone "Add to Home Screen" (iPhone users use the web app); Safari fetches /apple-touch-icon.png.
render(svg(scaled(mark(), 0.92), { bg: COLORS.navy }), join(WEB_PUBLIC, "apple-touch-icon.png"), "180x180", { opaque: true });
render(svg(scaled(mark(), 0.92), { bg: COLORS.navy, radius: 224 }), join(WEB_PUBLIC, "icon-512.png"), "512x512");

console.log("Store & social (brand/store):");
// Google Play requires a 32-bit PNG (with alpha channel) for the 512 hi-res icon.
render(svg(scaled(mark(), 0.92), { bg: COLORS.navy }), join(BRAND, "store/play-store-icon-512.png"), "512x512");
banner(join(BRAND, "store/feature-graphic-1024x500.png"), 1024, 500, "Skip the line. Track your turn live.");
banner(join(BRAND, "store/social-preview-1280x640.png"), 1280, 640, "Skip the line. Track your turn live.");
console.log("Done.");
