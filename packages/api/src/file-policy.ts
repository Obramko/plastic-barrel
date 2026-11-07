import { effectiveSettings } from '@plastic-barrel/core';
import { type FilePolicy, GCODE_MEDIA_TYPE, type SettingsRepository } from '@plastic-barrel/db';

const BYTES_PER_MIB = 1024 * 1024;

/**
 * What the farm settings say about storing files (spec 3). Every call reads the farm settings
 * again, so a change applies to the next upload without a restart. A kind without a setting gets
 * null and keeps the backend its own code declares.
 */
export function filePolicy(settings: SettingsRepository): FilePolicy {
  const current = async () => effectiveSettings(await settings.farm(), {});
  return {
    async backendFor(kind) {
      const farm = await current();
      switch (kind.name) {
        case 'image':
          return farm.fileBackendImage;
        case 'config':
          return farm.fileBackendConfig;
        case 'gcode':
          return farm.fileBackendGcode;
        default:
          return null;
      }
    },
    async reserveBytes() {
      return (await current()).fileReserveMiB * BYTES_PER_MIB;
    },
    async compressionLevel(kind) {
      if (kind.name !== 'gcode') return null;
      const farm = await current();
      return farm.gcodeCompress === 'on' ? farm.gcodeCompressLevel : null;
    },
    compressibleMediaTypes: [GCODE_MEDIA_TYPE],
  };
}
