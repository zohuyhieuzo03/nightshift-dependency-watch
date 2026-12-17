import assert from "node:assert/strict";
import { test } from "node:test";
import { openIssues, qualityGate } from "../src/sonar.mjs";

function mockFetch(body, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fetchImpl, calls };
}
const failing = async () => {
  throw new Error("offline");
};

test("qualityGate reads the project status and passes the pull request", async () => {
  const { fetchImpl, calls } = mockFetch({ projectStatus: { status: "OK" } });
  assert.deepEqual(await qualityGate("org_app", { pullRequest: 7, fetchImpl }), { status: "OK" });
  const { url, options } = calls[0];
  assert.equal(url.origin + url.pathname, "https://sonarcloud.io/api/qualitygates/project_status");
  assert.equal(url.searchParams.get("projectKey"), "org_app");
  assert.equal(url.searchParams.get("pullRequest"), "7");
  assert.ok(options.signal instanceof AbortSignal);
});

test("qualityGate omits pullRequest when not given", async () => {
  const { fetchImpl, calls } = mockFetch({ projectStatus: { status: "ERROR" } });
  assert.deepEqual(await qualityGate("org_app", { fetchImpl }), { status: "ERROR" });
  assert.equal(calls[0].url.searchParams.has("pullRequest"), false);
});

test("qualityGate returns UNKNOWN on network and HTTP errors", async () => {
  const network = await qualityGate("k", { fetchImpl: failing });
  assert.deepEqual([network.status, network.error], ["UNKNOWN", "offline"]);
  const http = await qualityGate("k", { fetchImpl: mockFetch({}, { status: 404 }).fetchImpl });
  assert.equal(http.status, "UNKNOWN");
  assert.match(http.error, /404/);
});

test("openIssues returns the total and counts by severity", async () => {
  const issues = [{ severity: "MAJOR" }, { severity: "MAJOR" }, { severity: "BLOCKER" }];
  const { fetchImpl, calls } = mockFetch({ total: 250, issues });
  assert.deepEqual(await openIssues("org_app", { fetchImpl }), { total: 250, bySeverity: { MAJOR: 2, BLOCKER: 1 } });
  const { url } = calls[0];
  assert.equal(url.pathname, "/api/issues/search");
  assert.equal(url.searchParams.get("componentKeys"), "org_app");
  assert.equal(url.searchParams.get("resolved"), "false");
  assert.equal(url.searchParams.get("ps"), "100");
});

test("openIssues returns total null on network and HTTP errors", async () => {
  const network = await openIssues("k", { fetchImpl: failing });
  assert.deepEqual(network, { total: null, error: "offline" });
  const http = await openIssues("k", { fetchImpl: mockFetch({}, { status: 500 }).fetchImpl });
  assert.equal(http.total, null);
  assert.match(http.error, /500/);
});
