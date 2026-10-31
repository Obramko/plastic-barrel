# 0012. Printer models come from pluggable catalog sources; the server keeps the pictures

Status: Accepted · Date: 2026-10-27 · Pictures superseded by [0014](0014-file-storage-layer.md) · Spec: 3.2a, 3.2b, 3.2c, 4.12, 9.4

## Context

Typing in a printer's bed size, height and nozzles by hand is slow and error-prone, and the slicers
already know them. Orca Slicer keeps a database of several hundred printer models as JSON files and
pictures in its public GitHub repository (AGPL-3.0, like this project). Other sources may follow: a
PrusaSlicer bundle, a farm's own list, a vendor's file. GitHub limits anonymous requests, some farms
have no internet access, and the browser should not leak its viewers to a third party or break offline
because a picture lives elsewhere.

## Decision

- The core defines a catalog source interface: the current release, the vendors, a vendor's models,
  and for chosen models and nozzle variants the resolved model and profiles, plus the model picture.
  It says nothing about Orca, GitHub or files. Rate limits and refused tokens are typed errors of the
  interface, so the server can explain them the same way for every source.
- Each source is its own package. The first is `@plastic-barrel/catalog-orca`: it parses Orca's
  `resources/profiles` layout (vendor index, `machine_model` files, per-nozzle `machine` presets with
  `inherits`) and reads the files through a transport: GitHub at the latest release's commit, or a local
  folder for offline farms.
- Only the server talks to a source. Imported pictures and uploaded photos are stored in the database,
  addressed by their SHA-256, and served by the API with long caching. Bed textures and 3D bed models
  are never fetched.
- Every imported model and profile records its source and a source key, plus a reference (file, release,
  commit, file hash) for later updates. The import never deletes anything.
- An optional GitHub token raises the rate limit. It is a farm secret, stored encrypted like printer API
  keys, and never returned by the API.

## Consequences

A new source is a package that implements the interface; the API routes, the picker and the storage do
not change. Pictures in PostgreSQL are fine at catalog scale (a few hundred kilobytes per model) and
travel with `pg_dump`; when the files volume (spec 4.6.1) arrives they can move there. Tests never touch
the network: they run the Orca parser on synthetic files in Orca's format. Our repository holds no Orca
data, so the "no real products" rule holds.
