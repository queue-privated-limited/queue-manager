# Brand Guide: Queue Manager (`QM-35`)

## Mark

The mark is a **"Q" ring whose tail is a line of three dots**: people waiting in a queue, with the first in line about to be served. The master files are [`brand/logo-mark.svg`](../../brand/logo-mark.svg) (transparent) and [`brand/logo-app-icon.svg`](../../brand/logo-app-icon.svg) (on navy).

![App icon](../../apps/mobile/assets/icon.png)

## Colours

| Token | Hex | Use |
| :--- | :--- | :--- |
| Navy | `#0f172a` | Icon and splash background, primary buttons, headings (matches the app's primary colour) |
| White | `#ffffff` | The "Q" ring, text on navy |
| Teal | `#2dd4bf` | Queue dots, taglines and accents (decreasing opacity: 100% / 80% / 60%) |

The monochrome (Android 13+ themed icon) variant is a single-colour silhouette: ring and dots in one colour.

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
- Don't recolour the ring teal or the dots white, except in the monochrome variant.
- Don't stretch, rotate or add effects (shadows, gradients) to the mark.
