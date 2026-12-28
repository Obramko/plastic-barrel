/** A compiled `sparrow.wasm`, such as `WebAssembly.compile` gives. */
export type WasmModule = object;

/** The part of the WebAssembly API used here. TypeScript only has it with the DOM, which a server lacks. */
interface Wasm {
  Instance: new (module: WasmModule, imports: Record<string, Record<string, unknown>>) => {
    exports: Record<string, unknown>;
  };
  compile(bytes: Uint8Array): Promise<WasmModule>;
}

const wasm = (globalThis as unknown as { WebAssembly: Wasm }).WebAssembly;

export const compile = (bytes: Uint8Array): Promise<WasmModule> => wasm.compile(bytes);

export const start = (module: WasmModule, imports: Record<string, Record<string, unknown>>) =>
  new wasm.Instance(module, imports).exports;
