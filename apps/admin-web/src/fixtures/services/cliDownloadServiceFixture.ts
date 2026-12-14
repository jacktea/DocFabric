// P8-T021 pattern: ?demo=fixture implementation, loaded on demand only.
import type {
  CliDownload,
  CliDownloadList,
  CliDownloadService,
} from "../../services/cliDownloadService.ts";

const DEMO_DIGESTS = [
  "e4bb60af8cba9a4a2f3084f62958262daa7ea70a9514a8f754762df9a001b98d",
  "56739b03cc9b1538fa72d7dea7123d0a0c88d9a1359293dd271b3d3d0b8e4743",
  "c23bde350ef31b2f1aef4d431de1203b086e7b3de761cd3f300b45b3131a0c76",
  "7718d8f59521d8bc6d275301cf81d92766e6aaffec50219597694629b3148cfa",
  "8bba2183f771f4d758dd6770e5aea5ab4360eb9c727d4dff480059130c988d79",
  "86c179b37ca742552acbc3e59be95923f9976602483a93da0502832da574a916",
];

const DEMO_FILES: CliDownload[] = [
  {
    fileName: "docfabric-linux-amd64",
    os: "linux",
    arch: "amd64",
    size: 7106744,
    sha256: DEMO_DIGESTS[0],
  },
  {
    fileName: "docfabric-linux-arm64",
    os: "linux",
    arch: "arm64",
    size: 6619320,
    sha256: DEMO_DIGESTS[1],
  },
  {
    fileName: "docfabric-darwin-amd64",
    os: "darwin",
    arch: "amd64",
    size: 7243712,
    sha256: DEMO_DIGESTS[2],
  },
  {
    fileName: "docfabric-darwin-arm64",
    os: "darwin",
    arch: "arm64",
    size: 6751170,
    sha256: DEMO_DIGESTS[3],
  },
  {
    fileName: "docfabric-windows-amd64.exe",
    os: "windows",
    arch: "amd64",
    size: 7343104,
    sha256: DEMO_DIGESTS[4],
  },
  {
    fileName: "docfabric-windows-arm64.exe",
    os: "windows",
    arch: "arm64",
    size: 6719488,
    sha256: DEMO_DIGESTS[5],
  },
];

export interface FixtureCliDownloadOptions {
  available?: boolean;
}

export class FixtureCliDownloadService implements CliDownloadService {
  readonly demo = true;
  private options: FixtureCliDownloadOptions;

  constructor(options: FixtureCliDownloadOptions = {}) {
    this.options = options;
  }

  async list(): Promise<CliDownloadList> {
    if (this.options.available === false) {
      return { available: false, version: null, files: [] };
    }
    return {
      available: true,
      version: "1.0.8",
      files: DEMO_FILES.map((file) => ({ ...file })),
    };
  }
}
