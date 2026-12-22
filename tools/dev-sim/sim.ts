/**
 * Starts simulated Moonraker printers for local development: `pnpm dev:sim`.
 * Ports 17101-17104, API key `dev-key`. One prints, one heats and then stays too slow to reach a
 * print's temperature, one idles with its filament sensor switched off and its motors powered, as if
 * someone homed it and walked away, with a gantry to level, bed screws to measure, filament macros and
 * fans, and one prints into hardware trouble every few minutes: a hot host, an overheating stepper
 * driver, low voltage, and a filament runout that pauses the print until a new spool goes in.
 * Its PAUSE macro turns the runout sensor off, as some printers' macros do, and RESUME turns it on.
 * Each lists a camera that the simulator serves at `/webcam/`: a live MJPEG stream, a snapshot of a
 * stream the browser cannot play, one the browser cannot reach, and a stream turned on its side.
 * Each has months of jobs in its history from before the farm, which the farm reads into its mileage.
 *
 * `pnpm dev:sim --printers 60` starts a fleet of a busy farm instead (`planFleet`): ports from 17101
 * up, most printers printing, a few paused for a spool, shut down, unplugged or running hot, the rest
 * free. `--dark-at-min 10 --dark-for-min 5` takes the whole fleet off the network ten minutes in, for
 * five minutes, as a power cut at the location would.
 */
import { parseArgs } from 'node:util';
import {
  MoonrakerSim,
  planFleet,
  type SimJobStatus,
  startFleet,
} from '@plastic-barrel/moonraker-sim';

const { values: args } = parseArgs({
  options: {
    printers: { type: 'string' },
    seed: { type: 'string', default: '7' },
    'dark-at-min': { type: 'string' },
    'dark-for-min': { type: 'string', default: '5' },
  },
});
if (args.printers !== undefined) {
  const plan = planFleet(Number(args.printers), { seed: Number(args.seed) });
  const fleet = await startFleet(plan, { apiKey: 'dev-key', basePort: 17101, now: new Date() });
  const darkAtS = args['dark-at-min'] === undefined ? null : Number(args['dark-at-min']) * 60;
  const darkForS = Number(args['dark-for-min']) * 60;
  let elapsedS = 0;
  setInterval(() => {
    elapsedS += 1;
    if (darkAtS !== null && elapsedS === darkAtS) {
      console.log('The whole fleet goes off the network.');
      fleet.setOffline(true);
    }
    if (darkAtS !== null && elapsedS === darkAtS + darkForS) {
      console.log('The fleet is back on the network.');
      fleet.setOffline(false);
    }
    fleet.step(1);
  }, 1000);
  console.log(`Simulated fleet (API key dev-key):`);
  for (const { plan: printer, sim } of fleet.printers) {
    console.log(`  ${sim.url}  ${printer.name}  ${printer.role}`);
  }
  process.on('SIGINT', async () => {
    await fleet.stop();
    process.exit(0);
  });
} else {
  const printing = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17101 });
  const heating = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17102 });
  const idle = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17103 });
  const troubled = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17104 });
  // The simulators' history is stamped with their own clocks; start them at the real time, so it lines
  // up with the manager's.
  for (const printer of [printing, heating, idle, troubled]) printer.setTime(new Date());

  // Months of prints before the farm: mostly finished, now and then cancelled or cut off. The farm
  // reads them once into each printer's mileage.
  const HISTORY_FILES = ['cat-wand-handle.gcode', 'laser-mouse.gcode', 'feather-clip.gcode'];
  const HISTORY_ENDINGS: SimJobStatus[] = [
    'completed',
    'completed',
    'completed',
    'cancelled',
    'completed',
    'error',
  ];
  [printing, heating, idle, troubled].forEach((printer, index) => {
    const jobs = 30 + index * 15;
    for (let job = 0; job < jobs; job++) {
      const startedAt = new Date(Date.now() - (120 - job * (100 / jobs)) * 86_400_000);
      const status = HISTORY_ENDINGS[(job + index) % HISTORY_ENDINGS.length] ?? 'completed';
      const printedS = status === 'completed' ? 3600 + ((job * 1700) % 10_800) : 900;
      printer.addHistoryJob({
        filename: HISTORY_FILES[job % HISTORY_FILES.length] ?? 'laser-mouse.gcode',
        status,
        startedAt,
        endedAt: new Date(startedAt.getTime() + printedS * 1000 + 120_000),
        printedS,
        filamentMm: Math.round(printedS * 1.6),
      });
    }
  });
  printing.setWebcams([
    {
      name: 'Whisker cam',
      stream_url: '/webcam/?action=stream',
      snapshot_url: '/webcam/?action=snapshot',
    },
  ]);
  idle.setWebcams([
    {
      name: 'Nozzle cam',
      service: 'webrtc-camerastreamer',
      stream_url: '/webcam/webrtc',
      snapshot_url: '/webcam/?action=snapshot',
    },
  ]);
  heating.setWebcams([
    {
      name: 'Shelf cam',
      stream_url: '/webcam/?action=gone',
      snapshot_url: '/webcam/?action=gone',
    },
  ]);
  troubled.setWebcams([
    {
      name: 'Tail cam',
      stream_url: '/webcam/?action=stream',
      snapshot_url: '/webcam/?action=snapshot',
      rotation: 90,
      flip_horizontal: true,
    },
  ]);
  // Its PAUSE macro turns the runout sensor off; the RESUME below turns it back on (spec 4.5.10).
  troubled.setPauseMacroDisablesSensor(true);
  troubled.setWarnings(['Unparsed config option "purr" detected in section [server]']);

  printing.setFileMetadata('cat-wand-handle.gcode', { estimated_time: 3600 });
  printing.setStatus({
    print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode', print_duration: 0 },
    heater_bed: { temperature: 60, target: 60, power: 0.3 },
    virtual_sdcard: { progress: 0 },
  });
  heating.setStatus({ heater_bed: { temperature: 25, target: 60, power: 1 } });
  heating.setHeatRate('heater_bed', 1);
  // Some firmwares switch their filament sensors off outside prints (spec 4.10.7).
  idle.setFilamentSensorEnabled(false);
  // Three Z motors and force moves on: its axes move before they are homed. The heating printer lacks
  // the setting, so its page says what to add.
  idle.addMotion({
    kinematics: 'corexy',
    steppers: ['stepper_x', 'stepper_y', 'stepper_z', 'stepper_z1', 'stepper_z2'],
    forceMove: true,
  });
  heating.addMotion({ kinematics: 'cartesian' });
  idle.setSteppersEnabled(true);
  // Something to control and maintain: a gantry to level, filament macros and one of the farm's own.
  idle.addLevelling('z_tilt');
  // Four bed screws the probe measures, two of them off.
  idle.addScrewsTilt();
  idle.addFans({ part: true, generic: ['exhaust'] });
  idle.addMacros({
    LOAD_FILAMENT: { description: 'Loads filament into the hot end' },
    UNLOAD_FILAMENT: { description: 'Unloads filament from the hot end' },
    PURR_CLEAN_NOZZLE: { description: 'Wipes the nozzle on the brush' },
  });
  troubled.setFileMetadata('laser-mouse.gcode', { estimated_time: 14_400 });
  troubled.setStatus({
    print_stats: { state: 'printing', filename: 'laser-mouse.gcode', print_duration: 0 },
    virtual_sdcard: { progress: 0 },
  });
  let troubledPrintedS = 0;

  let tick = 0;
  setInterval(() => {
    tick += 1;
    printing.setStatus({
      print_stats: { print_duration: tick * 10 },
      virtual_sdcard: { progress: Math.min(1, tick / 360) },
    });
    // Once the first warm-up is over this printer is free, and heats too slowly to reach a print's
    // bed temperature: a start on it shows the pre-heat timeout.
    if (tick === 40) {
      heating.setStatus({ heater_bed: { target: 0 } });
      heating.setHeatRate('heater_bed', 0.01);
    }

    // A ten-minute cycle: the host heats up, then a driver overheats, then the voltage drops.
    const phase = tick % 600;
    troubled.setHost({
      cpuTemp: phase < 120 ? 50 + phase / 3 : 50,
      // A Raspberry Pi keeps the "since boot" bits after the dip.
      throttledBits: phase >= 300 && phase < 360 ? 0x50005 : tick >= 300 ? 0x50000 : 0,
    });
    troubled.setDriverStatus('stepper_x', phase >= 180 && phase < 240 ? { otpw: 1 } : {});
    // The spool runs out and the print pauses; a new spool goes in after 90 s and a person resumes the
    // print 30 s later. RESUME turns the sensor back on.
    if (phase === 420) troubled.setFilament(false);
    if (phase === 510) troubled.setFilament(true);
    if (phase === 540) {
      troubled.setFilamentSensorEnabled(true);
      troubled.setStatus({ print_stats: { state: 'printing' } });
    }
    if (phase < 420 || phase >= 540) {
      troubledPrintedS += 1;
      troubled.setStatus({
        print_stats: { print_duration: troubledPrintedS },
        virtual_sdcard: { progress: Math.min(1, troubledPrintedS / 14_400) },
      });
    }
    for (const sim of [printing, heating, idle, troubled]) {
      sim.tick(1);
      sim.sampleTemperatures();
    }
  }, 1000);

  console.log(
    [
      'Simulated printers (API key dev-key):',
      printing.url,
      heating.url,
      idle.url,
      `${troubled.url} (hardware trouble, a filament runout at minute 7 of every 10)`,
    ].join('\n  '),
  );
  process.on('SIGINT', async () => {
    await Promise.all([printing.stop(), heating.stop(), idle.stop(), troubled.stop()]);
    process.exit(0);
  });
}
