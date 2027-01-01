# california-skies

**▶ Play:** https://ideafactory-labs.github.io/california-skies/ — live once the first PR is merged.

> **Stage: experiment.** Created by [factory](https://github.com/krmayankk/factory) from
> [its idea file](https://github.com/krmayankk/factory/blob/main/ideas/california-skies.md). Built by agents behind CI and human approval gates;
> expect rough edges until the stage changes.

## What it is

A browser game: fly a small plane over the real hills and coast of the San Francisco Bay
Area and Marin, on a laptop or a phone. Built so far: **step 1, it flies** (see the idea
file's build order). Next: trees, fog, sound and time of day, then places to discover.

| Where | What |
|---|---|
| `site/js/flight.js` | the flight model: pure, deterministic, tested in Node |
| `site/js/terrain.js` | the baked elevation grid: heights for collision and for the mesh |
| `site/js/world.js`, `look.js`, `plane.js` | land, sea, sky, bridge, skyline; the shared light and haze; the plane |
| `site/js/input.js`, `main.js` | keyboard and touch; the loop, camera, crash and respawn |
| `tools/bake_terrain.py` | downloads open elevation data and bakes `site/terrain/` (needs numpy, Pillow) |
| `test/` | Node tests, and `test/browser/fly.mjs`, which plays the page at three screen sizes |

To play locally: `python3 -m http.server -d site` and open http://localhost:8000.

## Working on it

| Command | Does |
|---|---|
| `make test` | the project's checks (CI runs the same) |
| `make up` / `make down` | start / stop anything that costs money — only via the `live` workflow, after approval |
| `make verify` | the runtime check from the idea's "How we'll know it works" |
| `make evidence` | capture proof (logs, screenshots, cost) for the PR |

Guardrails this repository was born with are listed in [`CLAUDE.md`](CLAUDE.md).
