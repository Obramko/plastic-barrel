# The simulator follows Klipper's source, not a guess

## What we tried

The bed measurement saved the farm's mesh into its own profile and removed the profile afterwards. The
simulator assumed that removing a profile saved since Klipper started cancels the change waiting for
`SAVE_CONFIG`, and a test on the simulator confirmed that the measurement left nothing behind.

## What went wrong

Klipper's `configfile.remove_section` marks such a section for removal: the item stays, as null, and
`save_config_pending` stays true until `SAVE_CONFIG` or a restart. Real printers offered SAVE CONFIG
after every measurement, and the green test had only checked the simulator's guess against itself.

## What we do now

Behaviour the farm depends on is modelled in `packages/moonraker-sim` from Klipper's source, with the
file and function named in a comment, and checked on a real printer once. Here the simulator keeps
Klipper's autosave sections and pending items (`#configSet`, `#configRemove`), and the measurement
leaves nothing to save on Klipper's terms.
