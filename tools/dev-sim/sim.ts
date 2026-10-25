/**
 * Starts simulated Moonraker printers for local development: `pnpm dev:sim`.
 * Ports 17101-17103, API key `dev-key`. One prints, one heats, one idles.
 */
import { MoonrakerSim } from '@plastic-barrel/moonraker-sim';

const printing = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17101 });
const heating = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17102 });
const idle = await MoonrakerSim.start({ apiKey: 'dev-key', port: 17103 });

printing.setFileMetadata('cat-wand-handle.gcode', { estimated_time: 3600 });
printing.setStatus({
  print_stats: { state: 'printing', filename: 'cat-wand-handle.gcode', print_duration: 0 },
  heater_bed: { temperature: 60, target: 60, power: 0.3 },
  virtual_sdcard: { progress: 0 },
});
heating.setStatus({ heater_bed: { temperature: 25, target: 60, power: 1 } });

let tick = 0;
setInterval(() => {
  tick += 1;
  printing.setStatus({
    print_stats: { print_duration: tick * 10 },
    virtual_sdcard: { progress: Math.min(1, tick / 360) },
  });
  const bed = Math.min(60, 25 + tick);
  heating.setStatus({ heater_bed: { temperature: bed, power: bed >= 60 ? 0.3 : 1 } });
}, 1000);

console.log(
  ['Simulated printers (API key dev-key):', printing.url, heating.url, idle.url].join('\n  '),
);
process.on('SIGINT', async () => {
  await Promise.all([printing.stop(), heating.stop(), idle.stop()]);
  process.exit(0);
});
