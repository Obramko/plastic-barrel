import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';

/** An address the WLED driver may not call (camera light spec, section 8). */
export class WledAddressRefused extends Error {}

/** Where a WLED controller listens: a host name or an IPv4 address, and a port. */
export interface WledTarget {
  host: string;
  port: number;
}

/** What the address checks need; tests inject them. */
export interface NetworkOptions {
  /** Every IPv4 address a name resolves to; the system resolver by default. */
  resolve?: (host: string) => Promise<string[]>;
  /**
   * Lifts the private-network limit. It comes only from the server's environment variable
   * `PB_ALLOW_PUBLIC_LIGHT_ADDRESSES`, never from the web interface.
   */
  allowPublicAddresses?: boolean;
}

const HOST_NAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/**
 * Reads `host` or `host:port` (port 80 when left out). Anything else, such as a scheme, a path, a
 * user name or an IPv6 address, is refused: the driver builds the rest of the request itself.
 */
export function parseWledAddress(address: string): WledTarget {
  const match = /^([^:]+)(?::(\d{1,5}))?$/.exec(address.trim());
  const host = match?.[1];
  const port = match?.[2] === undefined ? 80 : Number(match[2]);
  if (host === undefined || !(isIPv4(host) || HOST_NAME.test(host))) {
    throw new WledAddressRefused(`${address} is not a host name or an IPv4 address`);
  }
  if (!(port >= 1 && port <= 65_535)) throw new WledAddressRefused(`${address} has no valid port`);
  return { host, port };
}

/** Whether an IPv4 address is in `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`. */
export function isPrivateIPv4(address: string): boolean {
  if (!isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return (
    a === 10 || (a === 172 && b !== undefined && b >= 16 && b <= 31) || (a === 192 && b === 168)
  );
}

async function systemResolve(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true, family: 4 });
  return found.map((entry) => entry.address);
}

/**
 * The addresses to connect to for `host`, every one of them checked. A name that resolves to any
 * address outside the private networks is refused as a whole, so a mixed answer cannot slip a
 * public address through.
 */
export async function allowedAddresses(
  host: string,
  options: NetworkOptions = {},
): Promise<string[]> {
  let addresses: string[];
  try {
    addresses = isIPv4(host) ? [host] : await (options.resolve ?? systemResolve)(host);
  } catch {
    throw new WledAddressRefused(`${host} does not resolve`);
  }
  if (addresses.length === 0) throw new WledAddressRefused(`${host} does not resolve`);
  if (options.allowPublicAddresses === true) return addresses;
  const outside = addresses.find((address) => !isPrivateIPv4(address));
  if (outside !== undefined) {
    throw new WledAddressRefused(`${host} is ${outside}, outside the private networks`);
  }
  return addresses;
}

/** Checks an address when a light is saved; the driver checks it again on every connection. */
export async function assertAllowedAddress(
  address: string,
  options: NetworkOptions = {},
): Promise<void> {
  await allowedAddresses(parseWledAddress(address).host, options);
}
