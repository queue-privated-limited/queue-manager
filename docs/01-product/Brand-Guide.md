# Brand Guide: Queue Manager (`QM-35`)

## Mark

The mark is **"Q Clock"**: a "Q" whose ring is a clock face (the wait) and whose tail is the Q's stroke in teal. It was chosen on 2026-12-05 from seven concepts; the comparison is kept in [`brand/concepts/icon-concepts-sheet.png`](../../brand/concepts/icon-concepts-sheet.png). The master files are [`brand/logo-mark.svg`](../../brand/logo-mark.svg) (transparent) and [`brand/logo-app-icon.svg`](../../brand/logo-app-icon.svg) (on navy).

![App icon](../../apps/mobile/assets/icon.png)

## Colours

| Token | Hex | Use |
| :--- | :--- | :--- |
| Navy | `#0f172a` | Icon and splash background, primary buttons, headings (matches the app's primary colour) |
| White | `#ffffff` | The "Q" ring and the minute hand, text on navy |
| Teal | `#2dd4bf` | Hour hand, centre pin and the Q's tail; taglines and accents |

The monochrome (Android 13+ themed icon) variant is a single-colour silhouette: ring, hands and tail in one colour.

## Assets

| File | Size | Where it's used |
| :--- | :--- | :--- |
| `apps/mobile/assets/icon.png` | 1024 opaque | `expo.icon`, the iOS/Android launcher icon (the OS applies its own mask) |
| `apps/mobile/assets/adaptive-icon.png` | 1024, transparent | Android adaptive foreground (mark inside the 66% safe zone; navy background set in `app.json`) |
| `apps/mobile/assets/monochrome-icon.png` | 1024, transparent | Android 13+ themed icon |
| `apps/mobile/assets/splash-icon.png` | 1024, transparent | `expo-splash-screen` (200 dp wide on navy) |
| `apps/mobile/assets/favicon.png` | 256 | Web favicon (Expo generates `favicon.ico`) |
| `apps/mobile/public/apple-touch-icon.png` | 180 opaque | iPhone **Add to Home Screen** for the web app (iPhone users use the web app) |
| `apps/mobile/public/icon-512.png` | 512 | Large web icon |
| `brand/store/play-store-icon-512.png` | 512, 32-bit PNG | Google Play hi-res icon |
| `brand/store/feature-graphic-1024x500.png` | 1024×500 | Google Play feature graphic |
| `brand/store/social-preview-1280x640.png` | 1280×640 | GitHub social preview and link previews |

![Feature graphic](../../brand/store/feature-graphic-1024x500.png)

## Regenerating

Every PNG above is generated from the mark defined in [`tools/brand/generate-icons.mjs`](../../tools/brand/generate-icons.mjs):

```bash
node tools/brand/generate-icons.mjs   # needs ImageMagick 7 (`magick`); BRAND_FONT=/path/to/Bold.ttf if no system bold font
```

Change the mark or colours in that script, re-run it, and commit the outputs. Don't edit the PNGs by hand.

## Usage

- Keep clear space around the mark of at least the inner radius of the ring.
- Keep the ring white and the hour hand and tail teal, except in the monochrome variant.
- The mark is drawn with filled paths only (capsules, even-odd ring) because ImageMagick's SVG renderer drops strokes and rotations. Keep it that way when editing.
- Don't stretch, rotate or add effects (shadows, gradients) to the mark.
