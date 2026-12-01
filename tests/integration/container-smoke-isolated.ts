import assert from "node:assert/strict";
import { pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const image = process.env.CONTAINER_SMOKE_IMAGE || "samen-railway-check";
const gatewayImage = process.env.CONTAINER_SMOKE_GATEWAY_IMAGE;
const runId = randomBytes(6).toString("hex");
const prefix = `sammen-smoke-${runId}`;
const resourcePattern = /^sammen-smoke-[a-f0-9]{12}-(app|db|failed|media|network|gateway)$/;
const appContainer = `${prefix}-app`;
const gatewayContainer = `${prefix}-gateway`;
const gatewayEnvironmentFile = path.join(tmpdir(), `${prefix}-gateway.env`);
const databaseContainer = `${prefix}-db`;
const failedContainer = `${prefix}-failed`;
const mediaVolume = `${prefix}-media`;
const network = `${prefix}-network`;
const databaseName = "sammen_container_smoke";
const databaseUser = "smoke";
const databasePassword = randomBytes(24).toString("base64url");
const payloadSecret = randomBytes(48).toString("base64url");
const householdSecret = randomBytes(48).toString("base64url");
const legacyPassword = `Legacy-${randomBytes(18).toString("base64url")}!9`;
const legacySalt = randomBytes(32).toString("hex");
// Payload <=3.91 stored an unprefixed 512-byte PBKDF2-SHA256 hash at 25,000 iterations.
const legacyHash = pbkdf2Sync(legacyPassword, legacySalt, 25_000, 512, "sha256").toString("hex");
const legacyEmail = `container-${runId}@example.invalid`;
const environmentFile = path.join(tmpdir(), `${prefix}.env`);
const outputDirectory = "/tmp/sammen-release-workers";
const logFile = path.join(outputDirectory, "final-container-smoke.log");
const secrets = [databasePassword, payloadSecret, householdSecret, legacyPassword, legacySalt, legacyHash];

for (const resource of [appContainer, databaseContainer, failedContainer, gatewayContainer, mediaVolume, network]) {
  assert(resourcePattern.test(resource), `Refusing unsafe disposable resource name: ${resource}`);
}

function redact(value: string): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, "[REDACTED]"), value);
}

function docker(arguments_: string[], allowFailure = false, input?: string): string {
  try {
    return execFileSync("docker", arguments_, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }).trim();
  } catch (error) {
    if (allowFailure) return "";
    const details = error instanceof Error && "stderr" in error
      ? String((error as Error & { stderr?: string }).stderr || "")
      : String(error);
    throw new Error(`Docker command failed: ${redact(details)}`);
  }
}

const delay = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function databaseCommand(arguments_: string[], input?: string): string {
  return docker(["exec", "-i", databaseContainer, "psql", "-X", "-U", databaseUser, "-d", databaseName, ...arguments_], false, input);
}

function migrationSnapshot(): string {
  return databaseCommand(["-Atc", "SELECT id || ':' || name || ':' || batch FROM payload_migrations ORDER BY id"]);
}

function databaseUserValue(id: string, column: "hash" | "salt"): string {
  assert(/^[a-zA-Z0-9-]+$/.test(id), "Native API returned an unsafe synthetic user ID");
  return databaseCommand(["-v", `fixture_id=${id}`, "-At"], `SELECT ${column} FROM users WHERE id = :'fixture_id';\n`);
}

function saveLogs(label: string, container: string): string {
  const logs = redact(docker(["logs", container]));
  appendFileSync(logFile, `\n--- ${label} ---\n${logs}\n`, { mode: 0o600 });
  return logs;
}

async function waitForDatabase(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (docker(["exec", databaseContainer, "pg_isready", "-U", databaseUser, "-d", databaseName], true)) return;
    await delay(500);
  }
  throw new Error("Disposable PostgreSQL container did not become ready");
}

async function waitForApplication(baseUrl: string): Promise<void> {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    const state = docker(["inspect", "--format", "{{.State.Status}}", appContainer], true);
    if (state === "exited" || state === "dead") throw new Error("Application container exited before HTTP readiness");
    try {
      const response = await fetch(baseUrl, { redirect: "follow", signal: AbortSignal.timeout(2_000) });
      if (response.status === 200) return;
    } catch {
      // Migration and server startup are still in progress.
    }
    await delay(500);
  }
  throw new Error("Application container did not become HTTP-ready");
}

function startApplication(port: number): void {
  docker([
    "run", "-d", "--name", appContainer,
    "--network", network, "--network-alias", "app.railway.internal",
    "--env-file", environmentFile,
    "-p", `127.0.0.1:${port}:3000`,
    "-v", `${mediaVolume}:/app/media`,
    image,
  ]);
}

async function assertRoute(baseUrl: string, route: string): Promise<void> {
  const response = await fetch(`${baseUrl}${route}`, { redirect: "follow", signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200, `${route} should return HTTP 200 (final URL: ${response.url})`);
}

async function verifyLegacyPasswordCompatibility(baseUrl: string): Promise<void> {
  const publicRegisterResponse = await fetch(`${baseUrl}/api/users/first-register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: legacyEmail, name: "Synthetic legacy administrator", password: legacyPassword }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(publicRegisterResponse.status, 403, "Public first-user registration must remain permanently disabled");

  const bootstrapInput = `${JSON.stringify({
    email: legacyEmail,
    name: "Synthetic legacy administrator",
    password: legacyPassword,
  })}\n`;
  const bootstrapOutput = docker([
    "exec", "-i", "--user", "node", appContainer,
    "node", "--import", "tsx", "scripts/bootstrap-admin.ts",
  ], false, bootstrapInput);
  assert.equal(bootstrapOutput.includes(legacyPassword), false, "Bootstrap CLI output must not expose its stdin password");

  const initialLoginResponse = await fetch(`${baseUrl}/api/users/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: legacyEmail, password: legacyPassword }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(initialLoginResponse.status, 200, "CLI-created administrator must authenticate through native login");
  const initiallyLoggedIn = await initialLoginResponse.json() as { user?: { id?: number | string } };
  const userId = String(initiallyLoggedIn.user?.id || "");
  assert(userId, "Native login should return the CLI-created synthetic identity");
  assert(initialLoginResponse.headers.get("set-cookie"), "Native login should establish a session cookie");

  const update = databaseCommand([
    "-v", `fixture_id=${userId}`,
    "-v", `legacy_hash=${legacyHash}`,
    "-v", `legacy_salt=${legacySalt}`,
  ], "UPDATE users SET hash = :'legacy_hash', salt = :'legacy_salt' WHERE id = :'fixture_id';\n");
  assert.match(update, /UPDATE 1/, "Only the synthetic administrator should receive the legacy hash fixture");
  assert.equal(databaseUserValue(userId, "hash"), legacyHash, "Fixture should contain the exact unprefixed legacy hash");

  const loginResponse = await fetch(`${baseUrl}/api/users/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: legacyEmail, password: legacyPassword }),
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(loginResponse.status, 200, "Payload 3.94 should authenticate the Payload 3.91 password format");
  const loggedIn = await loginResponse.json() as { token?: string; user?: { id?: number | string } };
  assert.equal(String(loggedIn.user?.id || ""), userId, "Legacy login should preserve the same identity");
  assert(loggedIn.token, "Native login should return a token for the synthetic administrator");
  secrets.push(loggedIn.token);
  const anonymousSummary = await fetch(`${baseUrl}/api/household-summary`, { signal: AbortSignal.timeout(10_000) });
  assert.equal(anonymousSummary.status, 403, "Administrator summary must reject anonymous requests, not serve a build-time error");
  const summary = await fetch(`${baseUrl}/api/household-summary`, {
    headers: { authorization: `JWT ${loggedIn.token}` },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(summary.status, 200, "Administrator summary should initialize with runtime credentials");
  assert.equal(summary.headers.get("cache-control"), "private, no-store");

  const rehashed = databaseUserValue(userId, "hash");
  assert.notEqual(rehashed, legacyHash, "Successful legacy login should opportunistically replace the hash");
  assert.match(rehashed, /^pbkdf2-sha256-(?:100k-)?v1:[a-f0-9]{64}$/, "Rehash should use a current Payload password format");
  assert.notEqual(databaseUserValue(userId, "salt"), legacySalt, "Opportunistic rehash should rotate the salt");
}

async function verifyGatewayNativeCookies(baseUrl: string): Promise<void> {
  if (!gatewayImage) return;
  const passwords = [randomBytes(24).toString("base64url"), randomBytes(24).toString("base64url")];
  const hashes = passwords.map((password) => docker(["run", "--rm", "-i", "--entrypoint", "caddy", gatewayImage, "hash-password"], false, `${password}\n`));
  const authorization = `Basic ${Buffer.from(`tester-one:${passwords[0]}`).toString("base64")}`;
  secrets.push(...passwords, ...hashes, authorization);
  writeFileSync(gatewayEnvironmentFile, [
    "PUBLIC_HOST=staging.example.test", "GATE_USER_ONE=tester-one", "GATE_USER_TWO=tester-two",
    `GATE_HASH_ONE=${hashes[0]}`, `GATE_HASH_TWO=${hashes[1]}`,
  ].join("\n") + "\n", { mode: 0o600 });
  const port = await unusedPort();
  docker(["run", "-d", "--name", gatewayContainer, "--network", network, "--env-file", gatewayEnvironmentFile, "-p", `127.0.0.1:${port}:3000`, gatewayImage]);
  type Options = { method?: string; headers?: Record<string, string>; body?: string };
  const call = (route: string, options: Options = {}): Promise<Response> => new Promise((resolve, reject) => {
    const req = request(`http://127.0.0.1:${port}${route}`, {
      method: options.method || "GET", signal: AbortSignal.timeout(20_000),
      headers: { host: "staging.example.test", origin: baseUrl, ...options.headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const headers = new Headers();
        for (const [name, values] of Object.entries(res.headers)) {
          for (const value of Array.isArray(values) ? values : values ? [values] : []) headers.append(name, value);
        }
        resolve(new Response(new Uint8Array(Buffer.concat(chunks)), { status: res.statusCode, headers }));
      });
      res.on("error", reject);
    });
    req.on("error", reject); req.end(options.body);
  });
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await call("/__gateway_health")).status === 200) { ready = true; break; } } catch { /* Starting. */ }
    await delay(250);
  }
  assert(ready, "Real application gateway did not become ready");
  assert.equal((await call("/api/users/login")).status, 401);
  const login = await call("/api/users/login", {
    method: "POST", headers: { authorization, "content-type": "application/json" },
    body: JSON.stringify({ email: legacyEmail, password: legacyPassword }),
  });
  assert.equal(login.status, 200, "Native administrator must log in through the gateway");
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  assert(cookie.startsWith("payload-token="), "Native login must return its own session cookie");
  secrets.push(cookie);
  assert.equal((await call("/api/household-summary", { headers: { authorization } })).status, 403, "Gate account is not an administrator");
  assert.equal((await call("/api/household-summary", { headers: { authorization, cookie } })).status, 200, "Native cookie authentication must survive the gateway");
  assert.equal((await call("/api/household-summary", { headers: { authorization, cookie, origin: "https://untrusted.example" } })).status, 403, "Gateway must not launder an untrusted Origin");
  assert.equal((await call("/api/users/first-register", { method: "POST", headers: { authorization, "content-type": "application/json" }, body: "{}" })).status, 403);
  const administratorHeaders = { authorization, cookie, "content-type": "application/json" };
  const invitation = await call("/api/household-invitation", { method: "POST", headers: administratorHeaders, body: "{}" });
  assert.equal(invitation.status, 200, "Invitation must load through the proxy using the configured public origin");
  const invitationData = await invitation.json() as { registrationUrl: string };
  assert(invitationData.registrationUrl.startsWith(`${baseUrl}/andrea-og-martin/register#`), "Invitation must use the configured public address");
  secrets.push(invitationData.registrationUrl);
  const household = await call("/api/household-admin", {
    method: "POST", headers: administratorHeaders,
    body: JSON.stringify({ requestKey: randomUUID(), contactName: "Proxy Test", email: "proxy@example.test", additionalMembers: [] }),
  });
  assert.equal(household.status, 201, "Administrator household creation must work through the proxy");
  const createdPost = await call("/api/posts", {
    method: "POST", headers: administratorHeaders,
    body: JSON.stringify({ title: "Proxy regression", description: "Disposable test post", _status: "published", visibility: "public", commentsEnabled: true }),
  });
  assert.equal(createdPost.status, 201, "Disposable comment target must be created");
  const postId = ((await createdPost.json()) as { doc: { id: number } }).doc.id;
  const commentBody = JSON.stringify({ requestKey: randomUUID(), body: "Disposable proxy comment", parentId: null });
  const comment = await call(`/api/posts/${postId}/comments`, { method: "POST", headers: administratorHeaders, body: commentBody });
  assert.equal(comment.status, 200, "Administrator comments must work through the proxy");
  for (const [route, body] of [["/api/household-invitation", "{}"], ["/api/household-admin", "{}"], [`/api/posts/${postId}/comments`, commentBody]]) {
    assert.equal((await call(route, { method: "POST", headers: { ...administratorHeaders, origin: "https://untrusted.example" }, body })).status, 403, "Cross-site requests must still be denied");
    assert.equal((await call(route, { method: "POST", headers: { ...administratorHeaders, "sec-fetch-site": "cross-site" }, body })).status, 403, "Explicit cross-site browser metadata must still be denied");
    assert.equal((await call(route, { method: "POST", headers: { authorization, "content-type": "application/json" }, body })).status, 403, "The staging gate alone must not authorize administrator operations");
  }
  console.log("PASS: real gateway preserves native auth and supports invitations, household creation and administrator comments while rejecting cross-site requests.");
}

async function main(): Promise<void> {
  const port = await unusedPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(logFile, "Container smoke test (secrets redacted)\n", { mode: 0o600 });
  writeFileSync(environmentFile, [
    `DATABASE_URL=postgresql://${databaseUser}:${databasePassword}@${databaseContainer}:5432/${databaseName}`,
    `PAYLOAD_SECRET=${payloadSecret}`,
    `HOUSEHOLD_ACCESS_SECRET=${householdSecret}`,
    `PUBLIC_SITE_URL=${baseUrl}`,
    "NODE_ENV=production",
  ].join("\n") + "\n", { mode: 0o600 });
  chmodSync(environmentFile, 0o600);

  docker(["network", "create", network]);
  docker(["volume", "create", mediaVolume]);
  docker([
    "run", "-d", "--name", databaseContainer, "--network", network,
    "-e", `POSTGRES_USER=${databaseUser}`,
    "-e", `POSTGRES_PASSWORD=${databasePassword}`,
    "-e", `POSTGRES_DB=${databaseName}`,
    "postgres:17-alpine",
  ]);
  await waitForDatabase();

  startApplication(port);
  await waitForApplication(baseUrl);
  const firstLogs = saveLogs("first startup", appContainer);
  assert.match(firstLogs, /Migrat(?:ing|ed)|migration/i, "First startup should execute the migration CLI");

  const firstSnapshot = migrationSnapshot();
  assert(firstSnapshot.length > 0, "Fresh database should contain completed migration records");
  await verifyLegacyPasswordCompatibility(baseUrl);
  await verifyGatewayNativeCookies(baseUrl);
  await Promise.all([
    assertRoute(baseUrl, "/"),
    assertRoute(baseUrl, "/andrea-og-martin"),
    assertRoute(baseUrl, "/andrea-og-martin/login"),
    assertRoute(baseUrl, "/admin"),
    assertRoute(baseUrl, "/api/globals/wedding"),
  ]);

  assert.equal(docker(["exec", appContainer, "sh", "-c", "awk '/^Uid:/{print $2}' /proc/1/status"]), "1000", "Server PID 1 must run as the non-root node user");
  // TypeScript is intentionally retained: Lexical declares it as an optional production peer.
  docker(["exec", appContainer, "sh", "-c", "npm ls --omit=dev --all >/dev/null && test -d node_modules/tsx && test -d node_modules/esbuild && test ! -e node_modules/@playwright/test && test ! -e node_modules/playwright-core && test ! -e node_modules/shadcn && test ! -e node_modules/vitest && test ! -e node_modules/eslint && test ! -e node_modules/tailwindcss && test ! -e node_modules/yaml"]);
  docker(["exec", "--user", "node", appContainer, "sh", "-c", "printf persistent-smoke > /app/media/container-smoke.txt"]);

  docker(["rm", "-f", appContainer]);
  startApplication(port);
  await waitForApplication(baseUrl);
  const secondLogs = saveLogs("second startup", appContainer);
  assert.match(secondLogs, /Reading migration files[\s\S]*Done\./i, "Second startup migration CLI should complete");
  assert.doesNotMatch(secondLogs, /Migrating:/i, "Second startup must not replay a migration");
  assert.equal(migrationSnapshot(), firstSnapshot, "Second startup must not alter completed migration records");
  assert.equal(docker(["exec", appContainer, "sh", "-c", "cat /app/media/container-smoke.txt"]), "persistent-smoke", "Mounted media must survive container replacement");

  docker([
    "run", "-d", "--name", failedContainer, "--network", network,
    "-e", "DATABASE_URL=postgresql://invalid:invalid@sammen-smoke-unreachable:5432/invalid",
    "-e", `PAYLOAD_SECRET=${payloadSecret}`,
    "-e", `HOUSEHOLD_ACCESS_SECRET=${householdSecret}`,
    image,
  ]);
  let failedState = "";
  for (let attempt = 0; attempt < 60; attempt += 1) {
    failedState = docker(["inspect", "--format", "{{.State.Status}}", failedContainer]);
    if (failedState === "exited") break;
    await delay(500);
  }
  assert.equal(failedState, "exited", "A migration connection failure must stop startup");
  assert.notEqual(docker(["inspect", "--format", "{{.State.ExitCode}}", failedContainer]), "0", "Migration failure must produce a non-zero exit");
  const failedLogs = saveLogs("expected migration failure", failedContainer);
  assert.doesNotMatch(failedLogs, /Ready in|Local:/, "Server must not start after migration failure");

  console.log("PASS: actual entrypoint migrated a fresh disposable database and served all smoke routes.");
  console.log("PASS: native login accepted a synthetic Payload 3.91 hash and opportunistically rehashed it.");
  console.log("PASS: restart skipped migrations, retained media, and kept the server non-root.");
  console.log("PASS: production npm tree excludes Playwright/shadcn; migration failure is fail-closed.");
}

try {
  await main();
} catch (error) {
  for (const container of [appContainer, gatewayContainer, databaseContainer]) {
    try {
      appendFileSync(logFile, `\n${container}: ${docker(["inspect", "--format", "status={{.State.Status}} oom={{.State.OOMKilled}} exit={{.State.ExitCode}}", container])}\n`, { mode: 0o600 });
      saveLogs("failure diagnostics", container);
    } catch { /* Preserve the original failure if a container never started. */ }
  }
  throw error;
} finally {
  for (const container of [gatewayContainer, appContainer, failedContainer, databaseContainer]) {
    assert(resourcePattern.test(container));
    docker(["rm", "-f", container], true);
  }
  assert(resourcePattern.test(mediaVolume));
  docker(["volume", "rm", "-f", mediaVolume], true);
  assert(resourcePattern.test(network));
  docker(["network", "rm", network], true);
  rmSync(environmentFile, { force: true });
  rmSync(gatewayEnvironmentFile, { force: true });
}
