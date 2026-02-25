# Astoria Colorbook Matcher

This app lets customers upload a color swatch image or a furnished room photo and returns the top 5 closest matches from Astoria Leather's Colorbook.

Each result includes:
- Line name
- Color name
- Estimated swatch color value
- A direct link to that leather line page on `astorialeather.com`

## How It Works

1. Server fetches `https://www.astorialeather.com/colorbook`.
2. Server parses swatch entries (line + color + swatch image URL).
3. Browser computes a representative color for each swatch image.
4. For room photos, the customer draws a focus box around the furniture piece to sample.
5. Browser computes the selected area's representative color (or full-image color if no selection is made).
6. Browser ranks by Lab color distance and shows top 5.

## Run Locally

```bash
cd /Users/mattkrakowski/Desktop/CODEX/astoria-colorbook-matcher
npm install
npm start
```

Then open `http://localhost:3000`.

## Notes

- The parser is tuned to the current Colorbook page structure. If Astoria updates that page structure, parsing rules in `server.js` may need adjustment.
- Swatch image color analysis is cached in browser localStorage for faster repeat use.
- If setup fails, open `http://localhost:3000/api/swatches?refresh=1` directly. The JSON `error` field now includes detailed fetch attempts to help diagnose connectivity or blocking issues.
- Use `http://localhost:3000/api/swatches/debug?refresh=1` to inspect parsed swatches (`line`, `color`, `imageUrl`, `source`) and confirm parser accuracy against the live site.
- Color matching now prefers exact hex values when available from page context; otherwise it uses dominant-tone sampling (not plain average) to reduce warm/cool lighting skew.
- The line links are mapped to these pages:
  - Beacon: `https://www.astorialeather.com/master-line-list/beacon-terracotta`
  - Hudson: `https://www.astorialeather.com/master-line-list/hudson-camouflage`
  - Jefferson: `https://www.astorialeather.com/master-line-list/jefferson-bordeaux`
  - Lodge: `https://www.astorialeather.com/master-line-list/lodge-biscotto`
  - Palmer: `https://www.astorialeather.com/master-line-list/palmer-almond`
  - Renaissance: `https://www.astorialeather.com/master-line-list/renaissance-aspen`
  - Selden: `https://www.astorialeather.com/master-line-list/selden-notte`
  - Whitney: `https://www.astorialeather.com/master-line-list/whitney-atomic`
