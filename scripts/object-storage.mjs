// Disposable S3-compatible object storage for root verification scripts.
// The container image is the exact RustFS digest pinned in deploy/compose.yaml
// (read, not duplicated), so integration and smoke runs exercise the same
// store build as the local development stack. Credentials are generated per
// run, passed only through the environment and never printed.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The pinned RustFS image reference from the Compose file. */
export function rustfsImage() {
  const compose = readFileSync(
    resolve(repository, "deploy/compose.yaml"),
    "utf8",
  );
  const match = compose.match(/image:\s*(rustfs\/rustfs@sha256:[0-9a-f]{64})/);
  assert(match, "deploy/compose.yaml must pin the RustFS image by digest");
  return match[1];
}

/**
 * Start a disposable RustFS container on a random loopback port and wait for
 * its health endpoint. The caller removes the container in `finally`.
 * @param {string} container
 * @returns {Promise<{endpoint: string, accessKey: string, secretKey: string, env: Record<string,string>}>}
 */
export async function startObjectStorage(container) {
  const accessKey = "docfabric-" + randomBytes(4).toString("hex");
  const secretKey = randomBytes(24).toString("base64url");
  const run = spawnSync(
    "docker",
    [
      "run",
      "--detach",
      "--name",
      container,
      "--publish",
      "127.0.0.1::9000",
      "--env",
      `RUSTFS_ACCESS_KEY=${accessKey}`,
      "--env",
      `RUSTFS_SECRET_KEY=${secretKey}`,
      "--env",
      "RUSTFS_VOLUMES=/data",
      rustfsImage(),
    ],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr || String(run.error));
  const mapping = spawnSync("docker", ["port", container, "9000/tcp"], {
    encoding: "utf8",
  });
  assert.equal(mapping.status, 0, mapping.stderr);
  const published = mapping.stdout.trim().split("\n")[0];
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const endpoint = `http://${published}`;
  // /health answers before the S3 API accepts requests (observed: 503 on the
  // first signed call right after health). Readiness is an unauthenticated
  // GET / (ListBuckets) being refused with 403, i.e. the API is up and
  // checking signatures; 5xx and connection errors mean "not yet". HEAD is
  // avoided: RustFS 1.0.3 answers HEAD / with 501 and HEAD /health hangs.
  let ready = false;
  for (let i = 0; i < 240 && !ready; i++) {
    try {
      const health = await fetch(`${endpoint}/health`);
      if (health.ok) {
        const api = await fetch(`${endpoint}/`);
        ready = api.status >= 400 && api.status < 500;
      }
    } catch {
      ready = false;
    }
    if (!ready)
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  assert(ready, "RustFS S3 API did not become ready");
  return {
    endpoint,
    accessKey,
    secretKey,
    env: {
      AWS_ENDPOINT_URL_S3: endpoint,
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: accessKey,
      AWS_SECRET_ACCESS_KEY: secretKey,
    },
  };
}
