/** The only modules a plugin's `require` can reach. */
export const HOST_MODULES = [
  "conduit",
  "react",
  "react-dom",
  "react/jsx-runtime",
  "zustand",
  "@tauri-apps/api/core",
  "@tauri-apps/api/event",
] as const;

export function makeRequire(modules: Record<string, unknown>): (name: string) => unknown {
  return (name: string) => {
    if (Object.prototype.hasOwnProperty.call(modules, name)) return modules[name];
    throw new Error(`Cannot require "${name}" in a Conduit plugin`);
  };
}

export function wrapSource(source: string, id: string): string {
  return `export default function (module, exports, require) {\n${source}\n}\n//# sourceURL=conduit-plugin://${id}/main.js`;
}

export function pickExport(moduleExports: unknown): unknown {
  if (moduleExports && typeof moduleExports === "object" && "default" in moduleExports) {
    const d = (moduleExports as { default: unknown }).default;
    if (d !== undefined && d !== null) return d;
  }
  return moduleExports;
}
