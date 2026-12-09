export interface AxisSpread {
  count: number;
  min: number | null;
  max: number | null;
  spread: number | null;
}

export interface AdminPageGeometrySnapshot {
  route: string;
  h1Text?: string | null;
  h1Left?: number | null;
  h1Top?: number | null;
  mainContentLeft?: number | null;
  topBarBottom?: number | null;
  headerButtonHeights?: number[];
  summaryBarHeight?: number | null;
  filterToolbarHeight?: number | null;
  firstDataSurfaceTop?: number | null;
  includeInDataSurfaceSpread?: boolean;
  scrollWidth?: number;
  clientWidth?: number;
}

export interface ReaderPageGeometrySnapshot {
  route: string;
  h1Count?: number;
  requireSingleH1?: boolean;
  containerLeft?: number | null;
  containerWidth?: number | null;
  bodyWidth?: number | null;
  scrollWidth?: number;
  clientWidth?: number;
}

export interface GeometryViolation {
  rule: string;
  route: string;
  detail: string;
}

export function computeAxisSpread(values: readonly number[]): AxisSpread;

export function evaluateAdminGeometryBaseline(
  snapshots: readonly AdminPageGeometrySnapshot[],
  options?: {
    maxH1LeftSpread?: number;
    maxH1TopSpread?: number;
    maxButtonHeightSpread?: number;
    expectedButtonHeight?: number | null;
    maxDataSurfaceTopSpread?: number;
    maxControlBarHeight?: number;
  },
): {
  ok: boolean;
  metrics: {
    h1LeftSpread: AxisSpread;
    h1TopSpread: AxisSpread;
    dataSurfaceTopSpread: AxisSpread;
  };
  violations: GeometryViolation[];
};

export function evaluateReaderGeometryBaseline(
  snapshots: readonly ReaderPageGeometrySnapshot[],
  options?: {
    maxContainerSpread?: number;
    maxBodyWidth?: number;
  },
): {
  ok: boolean;
  metrics: {
    containerLeftSpread: AxisSpread;
    containerWidthSpread: AxisSpread;
  };
  violations: GeometryViolation[];
};

export function runDemoFixtureBaseline(options?: {
  baseUrl?: string;
  strict?: boolean;
  withReader?: boolean;
  readerOnly?: boolean;
  readerBaseUrl?: string;
  readerDistDir?: string;
}): Promise<{
  mode: string;
  ok: boolean;
  pageErrors: string[];
  admin: unknown;
  reader: unknown;
}>;
