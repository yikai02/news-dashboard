import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import worker, { parseRetryAfterMs } from "../cloudflare-worker/worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

function createMemoryCache({ failOn = null } = {}) {
  const store = new Map();
  return {
    store,
    async match(req) {
      if (failOn === "match") throw new Error("cache match boom");
      const key = typeof req === "string" ? req : req.url;
      const entry = store.get(key);
      if (!entry) return undefined;
      return entry.clone();
    },
    async put(req, resp) {
      if (failOn === "put") throw new Error("cache put boom");
      const key = typeof req === "string" ? req : req.url;
      store.set(key, resp.clone());
    },
    async delete(req) {
      if (failOn === "delete") throw new Error("cache delete boom");
      const key = typeof req === "string" ? req : req.url;
      return store.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    GITHUB_PAT: "ghp_test_secret_token",
    GITHUB_OWNER: "yikai02",
    GITHUB_REPO: "news-dashboard",
    WORKFLOW_FILE: "update_and_deploy.yml",
    ALLOWED_ORIGIN: "https://yikai02.github.io",
    REFRESH_COOLDOWN_SEC: "900",
    NTFY_TOPIC: "test-alert-topic",
    ...overrides,
  };
}

function jsonResp(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function withMockedGlobals({ fetchImpl, cacheImpl }, fn) {
  const origFetch = globalThis.fetch;
  const origCaches = globalThis.caches;
  if (fetchImpl) globalThis.fetch = fetchImpl;
  if (cacheImpl !== undefined) {
    globalThis.caches = cacheImpl ? { default: cacheImpl } : undefined;
  }
  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
    globalThis.caches = origCaches;
  }
}

test("localhost CORS allowlist is disabled by default and gated by ALLOW_LOCALHOST=true", async () => {
  const cache = createMemoryCache();
  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async () => jsonResp({ workflow_runs: [] }),
    },
    async () => {
      // Default: localhost must be rejected with 403 and NOT echoed in ACAO
      const reqDenied = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "http://localhost:8080" },
      });
      const resDenied = await worker.fetch(reqDenied, makeEnv());
      assert.equal(resDenied.status, 403);
      assert.equal(resDenied.headers.get("Access-Control-Allow-Origin"), "https://yikai02.github.io");

      // Preflight OPTIONS with localhost when disabled should not echo localhost
      const optDenied = new Request("https://worker.example/api/refresh", {
        method: "OPTIONS",
        headers: { Origin: "http://127.0.0.1:3000" },
      });
      const resOptDenied = await worker.fetch(optDenied, makeEnv());
      assert.equal(resOptDenied.headers.get("Access-Control-Allow-Origin"), "https://yikai02.github.io");

      // Enabled via ALLOW_LOCALHOST="true": localhost is allowed
      const optAllowed = new Request("https://worker.example/api/refresh", {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:8080" },
      });
      const resOptAllowed = await worker.fetch(optAllowed, makeEnv({ ALLOW_LOCALHOST: "true" }));
      assert.equal(resOptAllowed.status, 204);
      assert.equal(resOptAllowed.headers.get("Access-Control-Allow-Origin"), "http://localhost:8080");
    }
  );
});

test("POST /api/refresh applies failure backoff cooldown when latest conclusion !== success", async () => {
  let dispatchCount = 0;
  const recentFailure = new Date(Date.now() - 60 * 1000).toISOString(); // 1 min ago (< 4 min failure cooldown)
  const cache = createMemoryCache();

  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async (url, init) => {
        if (String(url).includes("/dispatches")) {
          dispatchCount += 1;
          return new Response(null, { status: 204 });
        }
        return jsonResp({
          workflow_runs: [
            {
              id: 101,
              status: "completed",
              conclusion: "failure",
              updated_at: recentFailure,
              created_at: recentFailure,
            },
          ],
        });
      },
    },
    async () => {
      const req = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res = await worker.fetch(req, makeEnv());
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, "cooldown");
      assert.ok(body.retryAfterSec > 100 && body.retryAfterSec <= 240, `Expected failure cooldown retryAfterSec, got ${body.retryAfterSec}`);
      assert.equal(dispatchCount, 0, "Must not dispatch during failure backoff cooldown");
    }
  );
});

test("fetchLatestRun fails closed on 401/403/5xx/timeout, never dispatches, and sends PAT alert on 401/403", async () => {
  for (const scenario of [
    { name: "401 PAT expired", status: 401, expectAlert: true },
    { name: "403 PAT forbidden", status: 403, expectAlert: true },
    { name: "502 GitHub upstream error", status: 502, expectAlert: false },
    { name: "network timeout", throws: new DOMException("The operation timed out", "TimeoutError"), expectAlert: false },
  ]) {
    let dispatchCount = 0;
    const ntfyCalls = [];
    const cache = createMemoryCache();

    await withMockedGlobals(
      {
        cacheImpl: cache,
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.startsWith("https://ntfy.sh/")) {
            ntfyCalls.push({ url: u, body: init?.body });
            return new Response("ok", { status: 200 });
          }
          if (u.includes("/dispatches")) {
            dispatchCount += 1;
            return new Response(null, { status: 204 });
          }
          if (scenario.throws) throw scenario.throws;
          return new Response("raw secret github internal stacktrace", { status: scenario.status });
        },
      },
      async () => {
        const postReq = new Request("https://worker.example/api/refresh", {
          method: "POST",
          headers: { Origin: "https://yikai02.github.io" },
        });
        const postRes = await worker.fetch(postReq, makeEnv());
        assert.ok(postRes.status >= 500, `[${scenario.name}] POST should fail closed with 5xx, got ${postRes.status}`);
        const postBody = await postRes.json();
        assert.equal(postBody.status, "error");
        assert.equal("detail" in postBody, false, `[${scenario.name}] must not leak raw detail`);
        assert.equal(dispatchCount, 0, `[${scenario.name}] must NEVER dispatch on fetchLatestRun failure`);

        // Second call to GET /api/refresh/status must also fail closed (NOT return 200 idle)
        const getReq = new Request("https://worker.example/api/refresh/status", {
          method: "GET",
          headers: { Origin: "https://yikai02.github.io" },
        });
        const getRes = await worker.fetch(getReq, makeEnv());
        assert.ok(getRes.status >= 500, `[${scenario.name}] GET status should fail closed with 5xx, got ${getRes.status}`);
        const getBody = await getRes.json();
        assert.notEqual(getBody.status, "idle", `[${scenario.name}] must NOT pretend idle`);
        assert.equal("detail" in getBody, false);

        if (scenario.expectAlert) {
          assert.equal(ntfyCalls.length, 1, `[${scenario.name}] should send exactly 1 deduplicated ntfy alert`);
        } else {
          assert.equal(ntfyCalls.length, 0, `[${scenario.name}] should not send PAT alert`);
        }
      }
    );
  }
});

test("POST /api/refresh uses 15s caches.default Edge Lock to stop TOCTOU double dispatch and degrades cleanly without caches", async () => {
  let dispatchCount = 0;
  const oldSuccess = new Date(Date.now() - 3600 * 1000).toISOString();
  const cache = createMemoryCache();

  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async (url) => {
        if (String(url).includes("/dispatches")) {
          dispatchCount += 1;
          return new Response(null, { status: 204 });
        }
        return jsonResp({
          workflow_runs: [{ id: 200, status: "completed", conclusion: "success", updated_at: oldSuccess }],
        });
      },
    },
    async () => {
      const req1 = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res1 = await worker.fetch(req1, makeEnv());
      assert.equal(res1.status, 200);
      assert.equal((await res1.json()).status, "triggered");

      // Immediate second click (before GitHub lists the queued run) must hit Edge Lock
      const req2 = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res2 = await worker.fetch(req2, makeEnv());
      assert.equal(res2.status, 200);
      const body2 = await res2.json();
      assert.equal(body2.status, "running");
      assert.equal(dispatchCount, 1, "Second rapid click must be blocked by 15s Edge Lock");
    }
  );

  // Graceful fallback when caches.default throws or is unavailable
  dispatchCount = 0;
  await withMockedGlobals(
    {
      cacheImpl: createMemoryCache({ failOn: "match" }),
      fetchImpl: async (url) => {
        if (String(url).includes("/dispatches")) {
          dispatchCount += 1;
          return new Response(null, { status: 204 });
        }
        return jsonResp({
          workflow_runs: [{ id: 200, status: "completed", conclusion: "success", updated_at: oldSuccess }],
        });
      },
    },
    async () => {
      const req = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res = await worker.fetch(req, makeEnv());
      assert.equal(res.status, 200);
      assert.equal((await res.json()).status, "triggered");
      assert.equal(dispatchCount, 1);
    }
  );
});

test("GET /api/refresh/status enforces Origin/abuse protection and caches responses for 30s", async () => {
  let githubCalls = 0;
  const cache = createMemoryCache();

  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async () => {
        githubCalls += 1;
        return jsonResp({
          workflow_runs: [{ id: 300, status: "completed", conclusion: "success", updated_at: "2027-01-02T06:00:00Z" }],
        });
      },
    },
    async () => {
      // Missing Origin / Referer -> 403
      const anonReq = new Request("https://worker.example/api/refresh/status", { method: "GET" });
      const anonRes = await worker.fetch(anonReq, makeEnv());
      assert.equal(anonRes.status, 403);
      assert.equal(githubCalls, 0);

      // Disallowed Origin -> 403
      const badReq = new Request("https://worker.example/api/refresh/status", {
        method: "GET",
        headers: { Origin: "https://evil.example.com" },
      });
      const badRes = await worker.fetch(badReq, makeEnv());
      assert.equal(badRes.status, 403);
      assert.equal(githubCalls, 0);

      // Allowed Origin -> 200, cached for 30s
      const okReq1 = new Request("https://worker.example/api/refresh/status", {
        method: "GET",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const okRes1 = await worker.fetch(okReq1, makeEnv());
      assert.equal(okRes1.status, 200);
      assert.match(okRes1.headers.get("Cache-Control") || "", /max-age=30/);
      const body1 = await okRes1.json();
      assert.equal(body1.status, "completed");
      assert.equal(body1.runId, 300);

      // Second GET hits 30s edge cache without hitting GitHub API again
      const okReq2 = new Request("https://worker.example/api/refresh/status", {
        method: "GET",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const okRes2 = await worker.fetch(okReq2, makeEnv());
      assert.equal(okRes2.status, 200);
      assert.equal(githubCalls, 1, "Second status GET within 30s should be served from edge cache");
    }
  );
});

test("POST /api/refresh error responses never leak raw GitHub API detail", async () => {
  const oldSuccess = new Date(Date.now() - 3600 * 1000).toISOString();
  const cache = createMemoryCache();

  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async (url) => {
        if (String(url).includes("/dispatches")) {
          return new Response('{"message":"Bad credentials internal debug"}', { status: 500 });
        }
        return jsonResp({
          workflow_runs: [{ id: 400, status: "completed", conclusion: "success", updated_at: oldSuccess }],
        });
      },
    },
    async () => {
      const req = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res = await worker.fetch(req, makeEnv());
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.status, "error");
      assert.equal("detail" in body, false);
      assert.ok(!JSON.stringify(body).includes("Bad credentials"));
    }
  );
});

test("scheduled() respects HTTP 429 Retry-After header with bounded cap", async () => {
  const delays = [];
  let attempt = 0;

  await withMockedGlobals(
    {
      cacheImpl: createMemoryCache(),
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response("rate limited", { status: 429, headers: { "Retry-After": "4" } });
        }
        if (attempt === 2) {
          // Huge Retry-After must be capped (e.g. <= 15000ms)
          return new Response("rate limited", { status: 429, headers: { "Retry-After": "600" } });
        }
        return new Response(null, { status: 204 });
      },
    },
    async () => {
      await worker.scheduled(
        {},
        makeEnv({
          __sleep: async (ms) => {
            delays.push(ms);
          },
        })
      );
    }
  );

  assert.equal(attempt, 3);
  assert.equal(delays.length, 2);
  assert.equal(delays[0], 4000, `Expected 4000ms from Retry-After: 4, got ${delays[0]}`);
  assert.ok(delays[1] > 4000 && delays[1] <= 15000, `Expected bounded Retry-After cap (<=15000ms), got ${delays[1]}`);
});

test("CI workflow fixes nightly quiet-window max_age, runs tests, extends paths-ignore, and syncs asset hashes after rebase", () => {
  const wfPath = path.join(ROOT, ".github/workflows/update_and_deploy.yml");
  const raw = fs.readFileSync(wfPath, "utf8");

  // 1. Validate YAML syntax and structure with Python PyYAML
  const parsedJson = execFileSync(
    "python3",
    [
      "-c",
      `import json, sys, yaml
doc = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
# PyYAML parses bare 'on' key as True in YAML 1.1
triggers = doc.get("on") or doc.get(True)
print(json.dumps({"triggers": triggers, "jobs": list((doc.get("jobs") or {}).keys())}))`,
      wfPath,
    ],
    { encoding: "utf8" }
  );
  const parsed = JSON.parse(parsedJson);

  // 2. Check paths-ignore includes non-runtime paths
  const pathsIgnore = parsed.triggers?.push?.["paths-ignore"] || [];
  for (const required of ["docs/**", "tests/**", "cloudflare-worker/**", "AGENTS.md", ".gitignore"]) {
    assert.ok(
      pathsIgnore.includes(required),
      `Expected paths-ignore to include '${required}', got: ${JSON.stringify(pathsIgnore)}`
    );
  }

  // 3. Check automated test job exists and invokes node --test & unittest
  assert.ok(
    parsed.jobs.includes("test") || raw.includes("node --test"),
    "Workflow must include automated test gate"
  );
  assert.match(raw, /node --test/);
  assert.match(raw, /unittest discover -s tests -v/);

  // 4. Check quiet-window freshness threshold (< 8 -> 12.0, < 13 -> 2.0, else -> 6.0)
  assert.match(raw, /now\.hour\s*<\s*8[\s\S]{0,80}12\.0/);
  assert.match(raw, /now\.hour\s*<\s*13[\s\S]{0,80}2\.0/);

  // 5. Check git rebase asset hash resync logic exists & verify bash syntax on all workflow run blocks
  assert.match(raw, /sha256[\s\S]*index\.html|index\.html[\s\S]*sha256/i);

  // 6. Execute bash -n on every run step + actually run the extracted Python guard and rebase hash-resync snippets
  const checkScript = `
import hashlib, json, os, pathlib, re, subprocess, sys, tempfile, yaml
from datetime import datetime
from zoneinfo import ZoneInfo

doc = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
guard_py = None
resync_py = None
for job_name, job in doc["jobs"].items():
    for step in job.get("steps", []):
        script = step.get("run")
        if script:
            p = subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True)
            assert p.returncode == 0, f"bash -n failed in {job_name}/{step.get('name')}: {p.stderr}"
            if step.get("id") == "guard":
                m = re.search(r"python3 - <<'PY'\\n(.*?)\\nPY", script, re.S)
                assert m, "guard python snippet missing"
                guard_py = m.group(1)
            if "index.html" in script and "sha256" in script:
                m = re.search(r"python3 - <<'PY'\\n(.*?)\\nPY", script, re.S)
                assert m, "rebase hash resync python snippet missing"
                resync_py = m.group(1)

assert guard_py and resync_py

# Execute actual extracted guard Python across Taipei quiet window (04:52), morning (10:15), afternoon (17:00)
def run_guard(now_iso, gen_iso):
    with tempfile.TemporaryDirectory() as td:
        td_path = pathlib.Path(td)
        (td_path / "public").mkdir()
        (td_path / "public" / "daily_news.json").write_text(json.dumps({"generatedAt": gen_iso}), encoding="utf-8")
        out_file = td_path / "gh_out.txt"
        out_file.write_text("", encoding="utf-8")
        patched = guard_py.replace(
            "now = datetime.now(tz)",
            f"now = datetime.fromisoformat({now_iso!r}).astimezone(tz)"
        )
        env = dict(os.environ, GITHUB_EVENT_NAME="schedule", GITHUB_OUTPUT=str(out_file))
        res = subprocess.run([sys.executable, "-c", patched], cwd=td, env=env, capture_output=True, text=True)
        assert res.returncode == 0, res.stderr
        return dict(line.split("=", 1) for line in out_file.read_text().strip().splitlines() if "=" in line)

assert run_guard("2027-01-02T04:52:00+08:00", "2027-01-01T20:30:00+08:00") == {"should_run": "false", "is_fallback": "false"}
assert run_guard("2027-01-02T04:52:00+08:00", "2027-01-01T14:00:00+08:00") == {"should_run": "true", "is_fallback": "true"}
assert run_guard("2027-01-02T10:15:00+08:00", "2027-01-02T08:00:00+08:00") == {"should_run": "true", "is_fallback": "true"}
assert run_guard("2027-01-02T10:15:00+08:00", "2027-01-02T09:45:00+08:00") == {"should_run": "false", "is_fallback": "false"}
assert run_guard("2027-01-02T17:00:00+08:00", "2027-01-02T14:00:00+08:00") == {"should_run": "false", "is_fallback": "false"}
assert run_guard("2027-01-02T21:15:00+08:00", "2027-01-02T14:00:00+08:00") == {"should_run": "true", "is_fallback": "true"}

# Execute actual extracted rebase hash resync Python against temp index.html + updated app.js/styles.css
with tempfile.TemporaryDirectory() as td:
    pub = pathlib.Path(td) / "public"
    pub.mkdir()
    (pub / "app.js").write_bytes(b"console.log('v2');")
    (pub / "styles.css").write_bytes(b"body{color:#000;}")
    (pub / "index.html").write_text(
        '<link href="./styles.css?v=00000000"><script src="./app.js?v=11111111"></script>',
        encoding="utf-8",
    )
    res = subprocess.run([sys.executable, "-c", resync_py], cwd=td, capture_output=True, text=True)
    assert res.returncode == 0, res.stderr
    html = (pub / "index.html").read_text(encoding="utf-8")
    expected_app = hashlib.sha256(b"console.log('v2');").hexdigest()[:8]
    expected_css = hashlib.sha256(b"body{color:#000;}").hexdigest()[:8]
    assert f"./app.js?v={expected_app}" in html, html
    assert f"./styles.css?v={expected_css}" in html, html

print("WORKFLOW_VERIFIED")
`;
  const verifyOut = execFileSync("python3", ["-c", checkScript, wfPath], { encoding: "utf8" });
  assert.match(verifyOut, /WORKFLOW_VERIFIED/);
});

test("parseRetryAfterMs handles numeric seconds, HTTP-date, invalid values, and caps delay", () => {
  assert.equal(parseRetryAfterMs("3", 15000), 3000);
  assert.equal(parseRetryAfterMs("120", 15000), 15000);
  const futureHttpDate = new Date(Date.now() + 4000).toUTCString();
  const parsedDateMs = parseRetryAfterMs(futureHttpDate, 15000);
  assert.ok(parsedDateMs >= 2000 && parsedDateMs <= 5000, `Expected ~4000ms for HTTP-date, got ${parsedDateMs}`);
  assert.equal(parseRetryAfterMs("not-a-date", 15000), null);
  assert.equal(parseRetryAfterMs(null, 15000), null);
});

test("POST /api/refresh allows dispatch after 4-minute failure backoff expires and alerts if dispatch returns 403", async () => {
  const oldFailure = new Date(Date.now() - 300 * 1000).toISOString(); // 5 min ago (> 240s backoff)
  const ntfyCalls = [];
  const cache = createMemoryCache();

  await withMockedGlobals(
    {
      cacheImpl: cache,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.startsWith("https://ntfy.sh/")) {
          ntfyCalls.push(u);
          return new Response("ok", { status: 200 });
        }
        if (u.includes("/dispatches")) {
          return new Response("Resource not accessible by personal access token", { status: 403 });
        }
        return jsonResp({
          workflow_runs: [{ id: 500, status: "completed", conclusion: "failure", updated_at: oldFailure }],
        });
      },
    },
    async () => {
      const req = new Request("https://worker.example/api/refresh", {
        method: "POST",
        headers: { Origin: "https://yikai02.github.io" },
      });
      const res = await worker.fetch(req, makeEnv());
      assert.equal(res.status, 502);
      const body = await res.json();
      assert.equal(body.status, "error");
      assert.equal("detail" in body, false);
      assert.equal(ntfyCalls.length, 1, "403 on dispatch should trigger PAT alert");
    }
  );
});
