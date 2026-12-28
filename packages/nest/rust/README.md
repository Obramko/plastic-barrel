# The layout module

`sparrow.wasm` lays outlines on a rectangular bed with [Sparrow](https://github.com/JeroenGar/sparrow). It is a WASI
preview 1 command, so the same file runs in a browser, in Node and in Python, and nobody needs a Rust compiler to use
it. It holds no search of its own: one start is one attempt.

## Request

One JSON object on standard input:

```json
{
  "items": [{ "outline": [[0, 0], [40, 0], [40, 40], [0, 40]], "count": 4 }],
  "width": 100,
  "height": 100,
  "spacing": 2,
  "rotations": [0, 90, 180, 270],
  "seconds": 10,
  "seed": 1
}
```

| Field | Meaning |
|---|---|
| `items` | outlines in millimetres, without holes, and how many copies of each |
| `width`, `height` | the bed along X and Y. The attempt ends at the first layout that fits. With `width` `null` it looks for the narrowest layout until the time is up |
| `spacing` | the least distance between two copies; half of it is kept to the edges |
| `rotations` | allowed angles in degrees; `null` for any angle |
| `seconds` | time for the attempt, up to 3600. A start can take slightly longer |
| `seed` | the same request with the same seed gives the same layout, unless the time ran out |

## Answer

One line of JSON on standard output:

- `{"width": 84.07, "placements": [{"item": 0, "x": 1.03, "y": 41.03, "angle": 270.0}, …]}`: a copy is its outline turned by
  `angle` counter-clockwise around (0, 0), then moved by `x`, `y`. The bed's front-left corner is (0, 0).
- `{"width": null, "placements": []}`: no layout in this attempt. More time or another seed may still find one.
- `{"error": "…"}`: the request makes no sense, or Sparrow refuses an outline, for example one that crosses itself.

To fill a bed, ask for one copy, then two, and so on until an attempt fails. A caller can stop between attempts.

## Limits

- The bed is a rectangle. Excluded areas, round beds and parts inside the holes of others are the caller's work.
- Coordinates are single precision inside. Snap outlines to 0.0001 mm first, or two points can become one and the
  outline is refused. Check a layout on your own outlines before you rely on it.
- An exact fit is not found: four squares of 50 mm need a bed of about 100.1 mm.

## Building

`rust/build.sh` builds the module with the compiler and crates pinned here; it needs `rustup`. `rust/build.sh --check`
compares a new build with the committed file, and CI runs it. The bytes do not depend on the folder it is built in.

The source here is AGPL-3.0-or-later like the rest of platenest. Sparrow is MIT and jagua-rs, the geometry under it, is
MPL-2.0; both are used unchanged. `LICENSES.txt` has them and every other crate in the file.
