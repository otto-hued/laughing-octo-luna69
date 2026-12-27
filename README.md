# The world tipping flat, for Quest 2

A space-time cube of how messages have travelled, seen in a headset. The floor is a map of the world and
history runs upward. Each message is a path that climbs while it travels, so the slope is the speed: a relay
rider climbs steeply, a ship leans, an undersea cable lies almost flat. The idea comes from Torsten
Hägerstrand's time geography and Charles-Joseph Minard's maps.

- **VR** stands you inside the map with history rising around you.
- **Passthrough** sets a model half a metre wide in your own room.

Open <https://otto-hued.github.io/laughing-octo-luna69/> in the Quest Browser to try it.

## Reading it

| Mark | Meaning |
| --- | --- |
| Slope of a path | Speed, on a two-thirds-power clock so that a year-long journey still fits |
| Dashed line | The reply |
| Spark size | How much one trip carries |
| Spark frequency | How often the service left. More than 24 in flight shows as a solid beam |
| Colour | Cost of one message in hours of an ordinary worker's wages, grey to gold. Red-orange was closed to ordinary people |

## Two ways to move through time

The **Slider moves** switch on the panel sets what the time slider does. **The map** slides a glass copy of the map
up and down through history. **Time** keeps one map still and slides history through it: the past hangs below the
map and what is still to come waits faintly above.

## The panels

Point at a panel and hold the grip to carry it; the stick pushes it away or draws it in. Add the other grip to
resize it. The strip under each panel does the same with the trigger: hold the bar to move, the corner to resize.
**A** or **X** hides the main panel, and brings back any panel that is out of sight.

## The data, honestly

Everything is in [`routes.js`](routes.js). Of 29 routes, 20 have at least one figure taken from a source, and
each lists which figures those are, with links. Nine are estimates throughout. Many sources are encyclopedia
pages, which are a starting point and not the last word.

- **Costs** are the weakest part. There is no common wage basis across the eras yet.
- **Paths** are placed by hand through known stops. Where the drawn line is shorter than the real road,
  `realKm` holds the better length.
- **Coverage** is partial. Songlines and message sticks in Aboriginal Australia, Aztec runners and Korean
  beacons are among those missing.

Corrections with a source are welcome.

## Running it

It is a plain static folder: no build step, no dependencies to install, nothing loaded from other sites, no
tracking. Serve it from any `https://` address and open that in the Quest Browser. WebXR does not work over
plain `http://` or from a file on disk. For a quick look at the page itself, any local web server will do.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page with the VR and Passthrough buttons |
| `app.js` | The shell: headset session, render loop, error capture, reload |
| `world.js` | The scene, the controls and the interaction |
| `shaders.js`, `panel.js` | Drawing the marks, and the in-headset panels |
| `routes.js`, `scales.js` | The dataset, and how figures become positions, colours and text |
| `about.js` | The source list on the page |
| `coast.json` | Coastlines |
| `vendor/` | three.js and the fonts |

## Updating while someone is wearing the headset

Change the files, raise `VERSION` in `world.js`, publish, then press **Reload world** on the panel. New code and
data swap in and the session stays open. If the new version fails to load or draw, the old one comes back and
the panel says why. Only `app.js`, `about.js` and `index.html` need the page itself reloaded, which ends the session.

## Status

An early version. It runs on a Quest 2, but its frame rate there has not been measured yet.

## Licence

This project's own code, text and data are under the GNU Affero General Public License, version 3: see
[LICENSE](LICENSE). Third-party parts keep their own licences: see [THIRD-PARTY.md](THIRD-PARTY.md).
