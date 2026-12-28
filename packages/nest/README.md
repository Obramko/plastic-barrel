# Filling a bed

This package lays copies of parts on a printer's bed and writes the slicer project for them. It is the TypeScript
library of [platenest](https://github.com/kainpl/platenest) by Valeriy V. Pushkar, AGPL-3.0-or-later, with its layout
module in `rust/`, as sent to that repository in the pull requests
[5 to 9](https://github.com/kainpl/platenest/pull/9) (commit `c5ab437`). It knows nothing of plastic-barrel.

Changed here:

- the tests run under vitest;
- `src/grow.ts` is new: an outline with a brim around it;
- `src/wasm.ts` is new: the types of WebAssembly without those of a browser, for the server;
- `obstacle` takes anything that names its filaments, not only a part of a project.

Take a fix for the rest there too, so the two do not drift apart. The cases both languages share and their checker stay
in that repository.

`pnpm nest:wasm` builds `rust/sparrow.wasm` in a container with the pinned compiler, and `pnpm nest:wasm --check`
compares a new build with the committed file. Both need Docker and are not part of `pnpm check`. `rust/README.md` has
the module's format, `rust/LICENSES.txt` the licences of everything inside it.
