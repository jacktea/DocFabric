import type { components } from "@docfabric/core-client";
import { DEFAULT_API_BASE_URL, requestJson } from "./http.ts";

export type CliDownloadList = components["schemas"]["CliDownloadList"];
export type CliDownload = components["schemas"]["CliDownload"];

/**
 * The docfabric CLI builds bundled with this deployment (P3-T077/ADR-076).
 * Read-only: the list endpoint reports what the server image carries.
 */
export interface CliDownloadService {
  readonly demo: boolean;
  list(signal?: AbortSignal): Promise<CliDownloadList>;
}

export class HttpCliDownloadService implements CliDownloadService {
  readonly demo = false;
  private baseUrl: string;

  constructor(baseUrl = DEFAULT_API_BASE_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async list(signal?: AbortSignal): Promise<CliDownloadList> {
    const { data } = await requestJson<CliDownloadList>(
      `${this.baseUrl}/cli/downloads`,
      { signal },
    );
    return data;
  }
}

/**
 * Same-origin download URL. A plain anchor (not fetch) keeps the browser's
 * native progress/save behaviour, and the session cookie authorizes it.
 */
export function cliDownloadHref(
  file: Pick<CliDownload, "fileName">,
  baseUrl = DEFAULT_API_BASE_URL,
): string {
  return `${baseUrl.replace(/\/+$/, "")}/cli/downloads/${encodeURIComponent(
    file.fileName,
  )}`;
}

/** Human label per bundled platform, independent of target order. */
export function describeCliPlatform(file: CliDownload): string {
  const os =
    file.os === "linux" ? "Linux" : file.os === "darwin" ? "macOS" : "Windows";
  const arch =
    file.arch === "amd64"
      ? file.os === "darwin"
        ? "Intel (x86_64)"
        : "x86_64"
      : file.os === "darwin"
        ? "Apple Silicon (arm64)"
        : "arm64";
  return `${os} · ${arch}`;
}

/**
 * Two shell lines the user actually needs per platform: verify the download
 * against the advertised digest, then install it under the name the MCP
 * templates use (`docfabric`).
 */
export function cliInstallHint(file: CliDownload): string {
  if (file.os === "windows") {
    return `certutil -hashfile ${file.fileName} SHA256，与上方 sha256 比对后，把文件重命名为 docfabric.exe 并放入 PATH。`;
  }
  return `shasum -a 256 ${file.fileName}（Linux 为 sha256sum）与上方 sha256 比对后：chmod +x ${file.fileName} && sudo mv ${file.fileName} /usr/local/bin/docfabric`;
}

/** Fallback instruction when a deployment carries no bundled builds. */
export const CLI_SOURCE_BUILD_HINT =
  'cd backend && CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o docfabric ./cmd/docfabric';

/**
 * One-off first-run note for the unsigned binary (ADR-077: no code signing).
 * Browsers quarantine downloads on macOS and SmartScreen warns on Windows; the
 * console only explains the step, the CLI never performs it.
 */
export function cliFirstRunHint(
  file: Pick<CliDownload, "os" | "fileName">,
): string {
  if (file.os === "darwin") {
    return `macOS 会隔离浏览器下载的文件，首次运行前先执行：xattr -d com.apple.quarantine ./${file.fileName}`;
  }
  if (file.os === "windows") {
    return "首次运行若出现「Windows 已保护你的电脑」，选择「更多信息 → 仍要运行」。";
  }
  return "Linux 无需额外步骤。";
}
