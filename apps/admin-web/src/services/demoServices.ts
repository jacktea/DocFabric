type DemoModule = typeof import("../fixtures/demoServices.ts");
export type DemoServices = ReturnType<DemoModule["createDemoServices"]>;

let current: DemoServices | null = null;

/**
 * P8-T021: loads the dynamic fixture bundle exactly once. It is issued only by
 * demo-mode auth boot; production sessions never call it.
 */
export async function loadDemoServices(): Promise<DemoServices> {
  if (current) return current;
  const module = await import("../fixtures/demoServices.ts");
  current = module.createDemoServices();
  return current;
}

export function demoServices(): DemoServices {
  if (!current) {
    throw new Error("demo services requested before loadDemoServices()");
  }
  return current;
}

export function demoServicesReady(): boolean {
  return current !== null;
}
