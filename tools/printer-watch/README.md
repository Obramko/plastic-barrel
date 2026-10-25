# Printer watch

A read-only development tool. It connects to real printers through the Moonraker adapter, prints one
line per state change and can record raw traffic for test fixtures.

```bash
pnpm dev:watch                                   # watch until Ctrl+C
pnpm dev:watch --duration 120 --record .local-data/recordings
```

Printers come from `.local-data/printers.json` (gitignored):

```json
[{ "name": "Mittens", "baseUrl": "http://mittens.local:7125", "apiKey": "..." }]
```

The adapter only sends read-only Moonraker methods. Recordings contain private data (hosts, file
names, console text). Turn them into test fixtures with `fixtureFromRecording` from `scrub.ts`, which
keeps only status traffic and blanks every free-text field, and run the private terms check before
anything goes into the repository.
