# MusicLab

Browser-based music tools. Everything runs on your device; audio is never uploaded.

| Tab | What it does |
|---|---|
| **Tempo Match** | Detects the BPM of two songs and retimes the target to the reference. Two BPM detectors (autocorrelation, beat grid), two retiming methods (keep pitch, change pitch), WAV or MP3 output. |
| **Music Detection** | Compares a recorded or imported clip with songs in *your own library* by melody, harmony, timbre and percussion. Two ranking modes (classic, melody and harmony focus). Library fingerprints are stored in the browser (IndexedDB), not the audio. |
| **Melody Extraction** | Tracks the most prominent pitch line in any audio and replays it as a single synth voice, with a pitch plot and WAV or MP3 download. It is an estimate, not source separation. |

## Run it locally

The microphone only works on `https://` pages or `localhost`, so serve the folder instead of opening the file directly:

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Publish it with GitHub Pages

1. Create a new GitHub repository and upload everything in this folder (keep `vendor/`).
2. In the repository, open **Settings > Pages**, set the source to **Deploy from a branch**, choose your main branch and the root folder, and save.
3. After a minute or two the site is live at `https://<your-username>.github.io/<repository-name>/`.

Any static host works too (Netlify, Cloudflare Pages, and similar): upload the folder as is. No build step is needed.

## Files

- `index.html`: page structure
- `style.css`: styles, light and dark
- `app.js`: all logic. Extension points are the `TEMPO` (BPM detectors), `STRETCH` (retiming methods), `ENCODE` (output formats) and `RANGES` (melody registers) objects.
- `vendor/lame.min.js`: lamejs 1.2.1 MP3 encoder (LGPL-3.0, license in `vendor/LICENSE-lamejs.txt`)

## Known limits

- BPM detection assumes a steady tempo and can land on half, double or 3:2 of the true tempo. Edit the BPM by hand when it does.
- Music Detection only recognises songs you add to the library. It matches recordings of the same audio well, and does not match re-performances or covers.
- Melody Extraction can follow a bass line or harmony instead of the tune in dense mixes.
- Long files are decoded fully in memory, so very long tracks may be slow on phones.

## Before you publish

Add a `LICENSE` file of your choice for your own code. Keep `vendor/LICENSE-lamejs.txt` with the encoder.
