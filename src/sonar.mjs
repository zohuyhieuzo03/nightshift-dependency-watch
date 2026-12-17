const BASE = "https://sonarcloud.io";
const TIMEOUT_MS = 10000;

async function getJson(path, params, fetchImpl) {
  const url = `${BASE}${path}?${new URLSearchParams(params)}`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`SonarQube Cloud responded ${response.status} for ${path}`);
  return response.json();
}

/** Quality gate status of a project (or one of its pull requests); never throws. */
export async function qualityGate(projectKey, { pullRequest, fetchImpl = fetch } = {}) {
  const params = { projectKey };
  if (pullRequest !== undefined) params.pullRequest = String(pullRequest);
  try {
    const body = await getJson("/api/qualitygates/project_status", params, fetchImpl);
    return { status: body?.projectStatus?.status ?? "UNKNOWN" };
  } catch (error) {
    return { status: "UNKNOWN", error: error.message };
  }
}

function countBySeverity(issues) {
  const counts = {};
  for (const issue of issues) counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
  return counts;
}

/** Unresolved issues of a project: the total and the counts of the first page by severity; never throws. */
export async function openIssues(projectKey, { fetchImpl = fetch } = {}) {
  const params = { componentKeys: projectKey, resolved: "false", ps: "100" };
  try {
    const body = await getJson("/api/issues/search", params, fetchImpl);
    const issues = body?.issues ?? [];
    return { total: body?.total ?? issues.length, bySeverity: countBySeverity(issues) };
  } catch (error) {
    return { total: null, error: error.message };
  }
}
