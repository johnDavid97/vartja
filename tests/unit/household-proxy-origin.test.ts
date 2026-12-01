import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { householdErrorResponse, readHouseholdRequest } from "@/features/households/http/requests";

const publicOrigin = "https://staging.example.test";
function proxiedRequest(path = "/api/household-invitation", headers: Record<string, string> = {}, body = "{}") {
  return new Request(`http://[::]:3000${path}`, {
    method: "POST",
    headers: { origin: publicOrigin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers },
    body,
  });
}

describe("public origin behind a reverse proxy", () => {
  beforeEach(() => vi.stubEnv("PUBLIC_SITE_URL", publicOrigin));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    "/api/household-invitation", "/api/household-admin", "/api/household-registration",
    "/api/household-login", "/api/posts/1/comments", "/api/program-days/1/comments",
  ])("accepts the configured browser origin despite an internal HTTP request URL: %s", async (path) => {
    await expect(readHouseholdRequest(proxiedRequest(path))).resolves.toEqual({});
  });

  it.each(["https://other.example.test", "http://[::]:3000", "http://staging.example.test", "https://staging.example.test:444", "null", "", "https://staging.example.test.attacker.test"])("rejects nonmatching Origin %s", async (origin) => {
    await expect(readHouseholdRequest(proxiedRequest(undefined, { origin }))).rejects.toMatchObject({ status: 403 });
  });

  it("rejects absent origins and explicit cross-site requests", async () => {
    const request = proxiedRequest();
    request.headers.delete("origin");
    await expect(readHouseholdRequest(request)).rejects.toMatchObject({ status: 403 });
    await expect(readHouseholdRequest(proxiedRequest(undefined, { "sec-fetch-site": "cross-site" }))).rejects.toMatchObject({ status: 403 });
  });

  it("does not turn forged Host or forwarding headers into trusted origins", async () => {
    await expect(readHouseholdRequest(proxiedRequest(undefined, {
      origin: "https://attacker.example.test", host: "attacker.example.test",
      "x-forwarded-host": "attacker.example.test", "x-forwarded-proto": "https",
      forwarded: 'proto=https;host="attacker.example.test"',
    }))).rejects.toMatchObject({ status: 403 });
  });

  it("normalizes configured international domain names like the native admin configuration", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "https://vårtja.no/");
    await expect(readHouseholdRequest(proxiedRequest(undefined, { origin: "https://xn--vrtja-mra.no" }))).resolves.toEqual({});
  });

  it.each(["not a URL", "http://public.example.test", "https://example.test/wedding", "https://user:password@example.test", "https://example.test?query=1", "https://example.test/#fragment"])("fails closed for invalid public configuration %s", async (configured) => {
    vi.stubEnv("PUBLIC_SITE_URL", configured);
    const error = await readHouseholdRequest(proxiedRequest()).catch((value: unknown) => value);
    expect(error).toMatchObject({ status: 503 });
    const response = householdErrorResponse(error);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(configured);
  });

  it("preserves direct/local behavior when no public origin is configured", async () => {
    vi.stubEnv("PUBLIC_SITE_URL", "");
    await expect(readHouseholdRequest(new Request("http://localhost:3119/api/test", {
      method: "POST", headers: { origin: "http://localhost:3119", "content-type": "application/json" }, body: "{}",
    }))).resolves.toEqual({});
    await expect(readHouseholdRequest(proxiedRequest())).rejects.toMatchObject({ status: 403 });
  });

  it("preserves body type, size and JSON validation behind the proxy", async () => {
    await expect(readHouseholdRequest(proxiedRequest(undefined, { "content-type": "text/plain" }))).rejects.toMatchObject({ status: 415 });
    await expect(readHouseholdRequest(proxiedRequest(undefined, {}, "{"))).rejects.toMatchObject({ status: 400 });
    await expect(readHouseholdRequest(proxiedRequest(undefined, {}, JSON.stringify("x".repeat(32))), 16)).rejects.toMatchObject({ status: 413 });
  });
});
