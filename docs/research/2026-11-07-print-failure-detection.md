# Print failure detection: how BamDude uses Obico's model

*Researched 2026-11-07. An idea for some day: no plan and no commitment. Source snapshots: BamDude
`main` @ `d66d2bc` (2026-11-04), Obico server `release` @ `df8190e` (2026-11-06), PrintGuard `main` @
`fab9786` (2026-11-04). Nothing was installed or run.*

Tags: **[SRC]** read in code or config, **[DOCS]** read in project docs and not checked further,
**[INF]** my inference. `farm-tools-landscape.md` section 1.5 covers Obico as a product and
`bambu-ecosystem-tools.md` covers BamDude as a whole; neither is repeated here.

## TL;DR

1. BamDude runs only Obico's `ml_api` container beside itself. It sends frames of running prints,
   gets back boxes with confidences, and does the smoothing and the decision on its own side.
2. Running cost: a CPU is enough and the published floor is about 4 GB of RAM, but scoring goes through
   one worker, one frame at a time. Obico publishes no per-frame time, so farm capacity has to be measured.
3. Licence: the server and `ml_api` code are AGPL-3.0. The model weights have no stated licence. Calling a
   service the user runs is the clean path; bundling the weights is unclear.
4. Fit: plastic-barrel already has what a detector needs to find a frame, and spec 5.3.4 already names
   "camera CV" as an extension. It lacks an API to report print health, a way to show a frame through the
   manager, and any pause command.
5. PrintGuard (GPL-2.0) is a newer detector with a far smaller model and a better API. Its comparison with
   Obico's model comes from its own author and needs checking, but it should be weighed before Obico.

## 1. What the user gets

Off by default. BamDude classifies frames as safe, warning or failure [DOCS]. The docs list detachment and
spaghetti in the first 20 or so layers, mid-print blobs and bed clogging as targets [DOCS]. The model has a
single class named `failure`, so nothing tells these apart [SRC `ml_api/model/names`].

| Setting | Values |
|---|---|
| Sensitivity | `low`, `medium`, `high`: thresholds × 1.25, 1, 0.75 [SRC] |
| Action on failure | `notify` (default), `pause`, `pause_and_off`, which also cuts the smart plug [SRC]. There is no cancel. |
| Poll interval | 5 to 120 s, default 10 [DOCS, SRC] |
| Scope | master switch and per-printer list [DOCS] |
| Saved frames | off by default; limits of 15 days, 1 GB or 10,000 events, safe events evicted first [DOCS] |

A warning verdict does nothing by itself; only `failure` fires the action [SRC]. The notification is its own
opt-in event, kept apart from hardware errors [SRC, DOCS]. The docs promise one action per print, but all
state is dropped whenever the printer leaves `RUNNING`, so a resumed print warms up again and can fire
again [SRC, INF]. The docs also describe a short delay before the plug goes off; `obico_actions.py` has
none.

False positives get a 30-frame warm-up, smoothing, the sensitivity setting and advice on camera angle
[DOCS]. The backend modules I read have no "false alarm" or mute input. Obico's own server has a per-print
mute and a review of flagged frames [SRC `other_models.py`, DOCS]. Its guide says false alarms are the most
common mistake and lists bed clips, a glass bed's reflections and logos on the bed as triggers [DOCS].

One idea to copy: when a poll gives no verdict, the printer shows `error` or `unknown` and never `safe`,
because a print nobody checked must not look like a watched one [SRC `get_per_printer`].

## 2. How it works

```text
camera --> BamDude: JPEG kept 30 s in memory under a one-use 32-byte nonce
BamDude --> ml_api: GET /p/?img=<External URL>/api/v1/obico/cached-frame/<nonce>
ml_api --> BamDude: fetches that URL, runs the model, answers with detections
BamDude: sum confidences, smooth, classify, act
```

- Frames come from BamDude's own capture while the printer is `RUNNING`. If someone is watching the live
  view, it reuses that buffer, because some cameras accept only one reader [SRC].
- The API is `GET /p/?img=<url>` with `Authorization: Bearer <token>` when `ML_API_TOKEN` is set, and an open
  `GET /hc/` that answers `ok` or `error` [SRC `server.py`, `auth.py`]. The answer is
  `{"detections": [[label, confidence, [x, y, w, h]], ...]}`, boxes above 0.08 only [SRC].
- There is no way to post an image. The service fetches a URL itself, with a 0.1 s connect and 5 s read
  timeout. That is why BamDude caches frames, needs an External URL and needs reachability both ways [SRC].
- The model is adapted from YOLOv2, with 416×416 input and 23 convolutional layers [DOCS, SRC `model.cfg`].
  It runs on Darknet, ONNX Runtime or RKNN, whichever loads first [SRC `detection_model.py`].

Per frame, `current_p` is the sum of box confidences, so it can exceed 1 [SRC]. BamDude's docs call its
medium setting Obico's original thresholds. The constants match, but the formula differs [SRC both]:

| | Obico server | BamDude |
|---|---|---|
| Score | `(ewm - long mean) × sensitivity` | `max(ewm, short mean - long mean)` |
| Windows | EWM span 12, short 310, long 7200 frames | same |
| Levels | below 0.38 no, above 0.78 yes, between them compared with the short mean × 3.8 | 0.38 warning, 0.78 failure |
| Warn and pause | alert at that level, pause at 1.75 times it | one level, one configured action |
| Warm-up | 30 frames | 30 frames |
| Long mean | carried across prints | reset every print |

In BamDude the baseline never lowers the EWM term, so the drift suppression its docs describe does not
apply to that term [INF]. Obico tuned its parameters for 10 s between frames [SRC `settings.py`]. The windows
count frames, so any other interval changes how long they last [INF]. Reuse should start from the Obico
formula at 10 s.

## 3. What it costs to run

| Item | Figure | Source |
|---|---|---|
| Image | GPU image roughly 3 GB compressed; CPU image "an order of magnitude smaller" | `ml_api/Containerfile.cpu` |
| Weights | about 200 MB each for Darknet and ONNX, 102 MB for RKNN | `ml_api/Dockerfile` |
| Disk with BamDude's add-on | several GB for source, images and build cache | add-on page |
| RAM | at least 4 GB for the whole Obico server; about 4 GB on the host per BamDude | Obico hardware page, BamDude docs |
| CPU | Intel 4th generation has been enough; GPU optional, CUDA or OpenVINO | Obico hardware page |
| Too small | any Raspberry Pi, Jetson Nano 2 GB (the 4 GB model works) | Obico hardware page |
| Concurrency | one gunicorn worker | `docker-compose.yml`, `Containerfile.cpu` |
| Time per frame | none published; "many seconds per image" is possible on CPU | comment in `settings.py` |
| One measurement | 0.35 images/s on a Raspberry Pi 4B, measured by a competing project | PrintGuard README |
| Load | printers ÷ interval: 8 at 5 s is 1.6 frames/s | BamDude docs |

Scaling [INF]: load counts printers that are printing. At 10 s, 20 printing printers leave half a second per
frame on one worker. No source says whether an x86 CPU manages that. At the Pi figure the same worker
covers about three printers. BamDude polls printers in turn, so slow scoring stretches the cycle for all of
them. Obico's GPU guide still calls ONNX support beta, and the CPU image runs only ONNX [DOCS, SRC].

## 4. Licences

- `obico-server` is AGPL-3.0, and `ml_api/` lives in that repository with no licence of its own. There is
  no separate ML repository [SRC, GitHub API].
- The weights are not in git. The repository holds URLs and checksums, and the image build downloads them
  from obico.io. The RKNN file comes from a community repository that declares no licence [SRC, GitHub API].
- I found no licence or terms for the weights in the README, `CONTRIBUTING.md`, `docs/` or `ml_api/`. The
  blog calls detection "fully open-source" without naming a licence for the model, and the website terms
  cover only the hosted site [DOCS]. Whether the AGPL covers the weights is not stated, and the training
  images are not published.
- Darknet's fork is under the YOLO licence, which declares it public domain [SRC]. BamDude is AGPL-3.0.

| Use | What the licences say |
|---|---|
| Call a service the user runs | AGPL-3.0 sets conditions on conveying and on modified network versions. An unmodified service reached over HTTP is the user's own deployment. |
| Document or script a build on the user's machine | BamDude's model, per its add-on page: the user's build fetches the weights from Obico, and BamDude's repository holds no `ml_api` code [SRC]. Obico states no terms for this either way. |
| Bundle `ml_api` code | Same licence as ours, so AGPL-3.0 allows it with its usual conditions. That code could not take part in the dual licensing ADR 0016 keeps open. |
| Bundle the weights | Unclear: nothing grants redistribution. Ask Obico first. |

Porting Obico's Python smoothing into our code raises the same ADR 0016 question.

## 5. Fit with plastic-barrel

| Need | What exists | Gap |
|---|---|---|
| A frame | `Camera.snapshotUrl` from Moonraker's webcam list, in the public printer view (`packages/core/src/camera.ts`) | Nothing server-side fetches it. Spec 4.9.2 promises this for bots, but it is not built. |
| Light | `/api/camera-leases`; token holders are allowed (ADR 0015) | A detector's lease would keep the light on through every print |
| A separate process | Spec 5.3.4 lists camera CV as an extension; `packages/ext-telegram` is the working example | None |
| A warning | `Farm.setLightStuck` opens and closes a warning from outside the snapshot flow and notifies once (`packages/core/src/farm.ts`) | `WarningCondition` is a closed union and `GET /api/printers/:id/log` only reads |
| Pause | `print_paused` notes a pause from anywhere (spec 4.8.7) | The adapter has no pause and the write guard does not list `printer.print.pause`. The only stop is a person's emergency stop. |
| Write limits | `PB_PRINT_WRITE_HOSTS` and the guard cover every print command | A health report is no printer write, so it needs neither [INF]. A pause would need both. |

The smallest shape, with all names as sketches:

1. An API to report a print's health from a camera, for any detector:

   ```http
   PUT /api/printers/{id}/print-health
   {"camera": "Whiskers cam", "state": "failing", "score": 0.91, "source": "vision", "validForS": 60}
   ```

   `state` is `ok`, `suspect` or `failing`. `failing` opens a warning with the camera as its subject, and `ok`
   or the end of the print closes it. A report past `validForS` shows as "not checked", so a dead detector
   is visible.
2. An optional extension that follows the event stream, reads `snapshotUrl` for each printing printer every
   10 s, asks the detector for a score, smooths per print and calls that API. The smoothing lives here, so
   a detector with its own logic can report straight to the API.
3. The detector as a separate service the user runs. The manager never learns its name.

A failed "cat wand toy" on Whiskers would then show as a printer warning, reach the usual channels and wait
for a person.

Passing `snapshotUrl` straight to `/p/?img=` could remove BamDude's frame cache and External URL, since
BamDude built those to absorb slow RTSP keyframes [SRC]. This is untested on Moonraker cameras, the 0.1 s
connect timeout is tight, and the camera's rotation and flip would be ignored [INF].

What blocks it:

- Browsers cannot reach internal camera addresses, and the manager has no camera proxy (spec 4.9.1). A
  detector on the printers' network is unaffected, but a person elsewhere could not see the frame behind a
  warning, and a bot could not attach it. A route for "one current picture through the manager" would solve
  both and deliver spec 4.9.2. It fetches addresses a printer supplies, so it needs a network check like the
  WLED client's in ADR 0015.
- The API and warning condition above do not exist. ADR 0018, still proposed, may change how a new condition
  or notification kind is added.

Questions for the owner:

1. Does a detection only warn, or may it pause a print? The stance so far is that the manager reports and
   a person decides, and this note leaves that as it is. A pause would need an adapter method, a guard rule,
   a permission, a log entry and a heater policy; Obico turns the hotend off on pause by default [SRC].
2. Which detector should be tried first: Obico, PrintGuard or both behind the same API?
3. May a detector keep camera lights on for whole prints, or should it score whatever light there is?
4. Are frames kept as evidence? If so, for how long, and who may see them?
5. How does a person dismiss a false alarm: a mute for this print, a mute for this printer, or something else?
6. Is copying Obico's smoothing acceptable given ADR 0016, or should the detector's side own it?

## 6. Alternatives

- [PrintGuard](https://github.com/oliverbravery/PrintGuard): GPL-2.0, 375 stars, active, supports Moonraker.
  About 5 MB ShuffleNetV2 encoder at 224×224. `POST /classify` takes a JPEG body and returns a `defect_score`,
  so it needs no reachability back to us. It acts on a streak of bad frames. Its README claims, from the
  author's dissertation, on a Pi 4B against Obico's model: accuracy 93.6% and 53.8%, F1 0.937 and 0.411, 15.1
  and 0.35 images/s [DOCS]. It is a whole farm hub too, so we would use only a small part of it.
- [Print Guardian](https://github.com/nlaha/print-guardian): AGPL-3.0, Rust, runs Obico's Darknet model
  directly and pauses through Moonraker. Three stars, last push 2025-07.
- [klipper-print-failure-detection](https://github.com/CookiezRGood/klipper-print-failure-detection): a
  TensorFlow Lite YOLO model on the Klipper host, per printer. GitHub shows no licence.
- [Forgetti](https://github.com/willuhmjs/forgetti): MIT, has a Moonraker page. Its front page does not say how
  it detects.
- Printago, O.D.I.N. and OctoEverywhere Gadget are in `farm-tools-landscape.md`.

## What could not be established

- Time per frame on an x86 CPU or GPU, and the RAM of `ml_api` alone. Measuring them means running it.
- The licence of the weights.
- Detection and false alarm rates. Obico's blog says it publishes no single accuracy number. PrintGuard's
  figures are unverified, and I did not read the dissertation behind them.
- Which model generation the `release` branch ships. The blog says self-hosters get the second generation;
  the code passes `FD_1ST_GEN_PARAMS` and allows an enterprise override of the detection module [SRC].
- Which Dockerfile BamDude's installer builds. `obico-ml.sh` is not in the main repository, and its docs name
  `ml_api/Dockerfile`.
- The licence terms of PrintGuard's weights and training sets, beyond the repository's GPL-2.0.

## Sources

- BamDude: [feature docs](https://docs.bamdude.top/features/obico/),
  [add-on docs](https://docs.bamdude.top/addons/obico-ml/),
  [`obico_detection.py`](https://github.com/kainpl/bamdude/blob/d66d2bcf762582035b95d303234278424c6f02bf/backend/app/services/obico_detection.py),
  [`obico_smoothing.py`](https://github.com/kainpl/bamdude/blob/d66d2bcf762582035b95d303234278424c6f02bf/backend/app/services/obico_smoothing.py),
  [`obico_actions.py`](https://github.com/kainpl/bamdude/blob/d66d2bcf762582035b95d303234278424c6f02bf/backend/app/services/obico_actions.py)
- Obico code: [`ml_api/`](https://github.com/TheSpaghettiDetective/obico-server/tree/df8190ef7500459599ebf398c3d1f653754792fd/ml_api),
  [`prediction.py`](https://github.com/TheSpaghettiDetective/obico-server/blob/df8190ef7500459599ebf398c3d1f653754792fd/backend/lib/prediction.py),
  [`settings.py`](https://github.com/TheSpaghettiDetective/obico-server/blob/df8190ef7500459599ebf398c3d1f653754792fd/backend/config/settings.py),
  [LICENSE](https://github.com/TheSpaghettiDetective/obico-server/blob/df8190ef7500459599ebf398c3d1f653754792fd/LICENSE)
- Obico docs: [hardware requirements](https://www.obico.io/docs/server-guides/hardware-requirements/),
  [false alarms](https://www.obico.io/docs/user-guides/failure-detection-false-alarms/),
  [how detection works](https://www.obico.io/blog/how-obico-ai-failure-detection-works/),
  [terms](https://www.obico.io/terms.html)
- Darknet: [licence](https://github.com/AlexeyAB/darknet/blob/master/LICENSE)
- PrintGuard: [README](https://github.com/oliverbravery/PrintGuard),
  [API](https://github.com/oliverbravery/PrintGuard/blob/main/docs/api.md),
  [hardware](https://github.com/oliverbravery/PrintGuard/blob/main/docs/hardware.md)
