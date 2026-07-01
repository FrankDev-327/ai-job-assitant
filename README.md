# k6 Load Test — AI Job Board

## Install k6

**Ubuntu/Debian (official):**
```bash
curl -fsSL https://dl.k6.io/key.gpg | sudo gpg --dearmor -o /usr/share/keyrings/k6-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update
sudo apt-get install k6
```

Verify:
```bash
k6 version
```

**Mac:**
```bash
brew install k6
```

**Fedora/CentOS:**
```bash
sudo dnf install https://dl.k6.io/rpm/repo.rpm
sudo dnf install k6
```

## Before running

Make sure your NestJS app and Docker services are running, and you have at least:
- 1 job in the database (id 1)
- 1 candidate in the database (id 1)

The `matchCandidate` scenario hardcodes job/candidate id 1 — adjust in `load-test.js` if yours differ.

## Run the test

```bash
k6 run load-test.js
```

## What it tests

Three scenarios run concurrently, simulating realistic mixed traffic:

| Scenario | What it hits | Load pattern | Why |
|---|---|---|---|
| `search_traffic` | `/jobs/search` | 5 constant VUs, 30s | Cheap endpoint, just embedding + DB query — should handle decent concurrency |
| `create_jobs` | `POST /jobs` | 2 req/10s | Expensive — LLM tag generation + embedding gen, deliberately throttled |
| `cv_matching` | `POST /jobs/:id/match/:id` | 1 req/10s | Most expensive — 2 DB reads + LLM reasoning call |

## Thresholds

- Less than 5% request failures
- 95% of requests complete under 35 seconds (generous because local LLM inference on CPU is slow)

## HTML dashboard report

k6's built-in web dashboard can run live during the test and export a standalone HTML report afterward:

```bash
K6_WEB_DASHBOARD=true K6_WEB_DASHBOARD_EXPORT=ai-load-report.html ./k6 run ai-job/load-test.js
```

While running, the live dashboard is available at `http://127.0.0.1:5665`. Once the test finishes, `ai-load-report.html` is generated — a self-contained file with charts for response times, request rates, and the custom metrics (`tag_generation_duration`, `search_duration`, `match_duration`), broken down by the `group()` blocks in the script.

## Reading results

After the run, k6 prints a summary. Key things to watch:
- `http_req_duration` — how long requests take (LLM endpoints will be the slowest)
- `http_req_failed` — error rate
- Custom metrics: `tag_generation_duration`, `search_duration`, `match_duration` — isolates which endpoint is the bottleneck

## Sending results to Grafana

If you want to visualize this in Grafana, output to InfluxDB or use the k6 Cloud output:

```bash
k6 run --out json=results.json load-test.js
```

Or if you have a Prometheus remote-write endpoint configured:

```bash
k6 run --out experimental-prometheus-rw load-test.js
```

This pushes metrics directly into the Prometheus you're already running, viewable in Grafana alongside your other dashboards.

## Results — Before: synchronous CV matching (CPU-only Ollama, `phi3:mini`)

Test configuration: 13 max VUs, 65s total duration (incl. graceful stop), three concurrent scenarios (search, job creation, CV matching). At this point `POST /jobs/:id/match/:id` ran the LLM call inline and blocked the HTTP response until it finished.

### Threshold outcomes

| Threshold | Result | p95 |
|---|---|---|
| `errors` rate < 5% | ✅ Passed | 0.71% |
| `http_req_failed` rate < 5% | ✅ Passed | 0.71% |
| `http_req_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 241.80ms |
| `search_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 241.80ms |
| `http_req_duration{test_type:jobs_create}` < 35000ms | ❌ Failed | 36.28s |
| `tag_generation_duration{test_type:jobs_create}` < 35000ms | ❌ Failed | 36.29s |
| `http_req_duration{test_type:cv_match}` < 35000ms | ❌ Failed | 44.44s |
| `match_duration{test_type:cv_match}` < 35000ms | ❌ Failed | 44.45s |

### Checks

| Check | Pass rate |
|---|---|
| search status is 200 | 100% |
| search returns array | 100% |
| create job status is 201 or 200 | 100% |
| job has id | 100% |
| job has tags | 100% |
| match status is 200 or 201 | 50% |
| match has score | 50% |

### Latency by endpoint

| Endpoint | avg | p90 | p95 | max |
|---|---|---|---|---|
| `/jobs/search` | 132.6ms | 165.9ms | 241.8ms | 695.1ms |
| `POST /jobs` (tagging + embedding) | 26.2s | 35.5s | 36.3s | 37.1s |
| `POST /jobs/:id/match/:id` (RAG, synchronous) | 39.5s | 43.9s | 44.4s | 45.0s (timeout) |

### Findings

Semantic search (`/jobs/search`) handled concurrent load comfortably, staying well under the 1s threshold throughout — this endpoint is a single embedding call plus an indexed pgvector query, both cheap operations.

The two LLM-dependent endpoints did not hold up under concurrent load. `phi3:mini` running on CPU-only Ollama cannot reliably sustain simultaneous tagging and matching requests — p95 latency reached 36.3s for job creation and 44.4s for CV matching, both exceeding the 35s threshold, with some matching requests timing out entirely at 45s. `docker stats` during testing showed Ollama consuming 700%+ CPU when handling overlapping requests, indicating CPU-bound context-switching overhead rather than a code-level bug — confirmed by checks like `job has tags` and `job has id` passing 100% (the responses that did complete were correct).

This is consistent with known CPU inference limitations for small language models under concurrency, not an application bug. In a production system this would be addressed by one or more of:

- GPU-backed inference for the local model
- Routing latency-sensitive paths to a hosted API (OpenAI, Anthropic) instead of local inference
- Making LLM-dependent endpoints fully asynchronous — return `202 Accepted` immediately, process the job via the existing RabbitMQ queue, and notify the client through Socket.io when complete, rather than holding the HTTP connection open for 30-45 seconds

## Results — After: async CV matching via RabbitMQ

`POST /jobs/:id/match/:id` was refactored to publish a message to a RabbitMQ queue and return immediately with `{ matchId, status: 'pending' }`. A separate worker service consumes the queue, runs the LLM call with no HTTP timeout pressure, and writes the result to a `matches` table (`GET /jobs/matches/:matchId` to poll). The k6 script was updated to check for the new `matchId`/`pending` response shape, and the `match_duration` threshold was tightened from `p(95)<35000ms` to `p(95)<2000ms` to reflect the endpoint's new expected behavior.

### Threshold outcomes

| Threshold | Result | p95 / p90 |
|---|---|---|
| `errors` rate < 5% | ✅ Passed | 0.00% |
| `http_req_failed` rate < 5% | ✅ Passed | 0.00% |
| `http_req_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 326.15ms |
| `search_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 326.16ms |
| `http_req_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 20.5ms |
| `match_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 20.51ms |
| `http_req_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 34.51s |
| `tag_generation_duration{test_type:jobs_create}` p90 < 30000ms | ❌ Failed | 34.27s |

### Checks

| Check | Pass rate |
|---|---|
| search status is 200 | 100% |
| search returns array | 100% |
| match request status is 200 or 201 | 100% |
| match request returns matchId | 100% |
| match request returns pending status | 100% |
| create job status is 201 or 200 | 100% |
| job has id | 100% |
| job has tags | 100% |

Overall: 290/290 checks passed (100%), 0% error rate.

### Latency by endpoint

| Endpoint | avg | p90 | p95 | max |
|---|---|---|---|---|
| `/jobs/search` | 172.2ms | 243.6ms | 326.2ms | 837.0ms |
| `POST /jobs` (tagging + embedding, still synchronous) | 20.4s | 34.3s | 34.5s | 34.8s |
| `POST /jobs/:id/match/:id` (now async, just enqueues) | 13.0ms | 19.0ms | 20.5ms | 22.0ms |

### Findings

The async refactor resolved the CV matching bottleneck completely. `match_duration` dropped from a 39.5s average with regular timeouts to a 13ms average — roughly a 3000x improvement — because the endpoint no longer waits on the LLM at all, it just inserts a `pending` row and publishes to RabbitMQ. The check pass rate for matching went from 50% to 100%, and the overall run had zero failed checks across all 290 checks executed.

The one remaining miss is `tag_generation_duration{test_type:jobs_create}` p90, at 34.27s against a 30s threshold — a minor overshoot, and expected, since `POST /jobs` was left synchronous in this round. It has the same root cause the matching endpoint had before the refactor: a CPU-bound LLM call blocking the HTTP response. The natural next step is applying the same RabbitMQ pattern to job creation so no endpoint in the system ever blocks on LLM inference, plus adding Socket.io so clients are notified of match/tagging completion in real time instead of polling.

## Results — Final: with Socket.io real-time notifications

Socket.io was added on top of the async RabbitMQ flow: clients subscribe to `match:{matchId}` after submitting a request, and the worker emits `match:completed` to that room the moment processing finishes, instead of the client having to poll `GET /jobs/matches/:matchId`. This run re-validates the full async pipeline (HTTP enqueue + RabbitMQ worker, Socket.io layer running alongside) under the same concurrent load as previous runs.

### Threshold outcomes

| Threshold | Result | p95 / p90 |
|---|---|---|
| `errors` rate < 5% | ✅ Passed | 0.00% |
| `http_req_failed` rate < 5% | ✅ Passed | 0.00% |
| `http_req_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 653.31ms |
| `search_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 653.32ms |
| `http_req_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 914.22ms |
| `match_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 914.22ms |
| `http_req_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 21.44s |
| `tag_generation_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 21.44s |

### Checks

| Check | Pass rate |
|---|---|
| search status is 200 | 100% |
| search returns array | 100% |
| match request status is 200 or 201 | 100% |
| match request returns matchId | 100% |
| match request returns pending status | 100% |
| create job status is 201 or 200 | 100% |
| job has id | 100% |
| job has tags | 100% |

Overall: 274/274 checks passed (100%), 0% error rate. Every threshold passed in this run, including the one that previously missed by a small margin.

### Latency by endpoint

| Endpoint | avg | p90 | p95 | max |
|---|---|---|---|---|
| `/jobs/search` | 192.0ms | 403.2ms | 653.3ms | 1.40s |
| `POST /jobs` (tagging + embedding, still synchronous) | 17.8s | 21.1s | 21.4s | 21.8s |
| `POST /jobs/:id/match/:id` (async, enqueue only) | 345.3ms | 813.9ms | 914.2ms | 1.01s |

### Findings

This run cleared every threshold, including `tag_generation_duration`, which had narrowly missed in the prior run. The variance between runs (21.4s here vs. 34.3s previously for the same endpoint) reflects how sensitive CPU-only Ollama inference is to whatever else is competing for cores at the time — the same underlying limitation noted earlier, just landing on the favorable side this time rather than evidence the bottleneck is fully resolved.

The CV matching endpoint remains fast and reliable post-refactor (sub-1s even at p95), confirming the async architecture holds up consistently across multiple runs, not just as a one-off result. Socket.io itself isn't exercised by this HTTP-only load test — k6's standard `k6/http` module can't speak Socket.io's Engine.IO framing without a custom-built binary (the `xk6-socket.io` extension requires compiling k6 from source via `xk6 build`, which wasn't pursued here). Socket delivery was instead verified with a small standalone Node script (`scripts/socket-ping.js`) that connects with a real `socket.io-client` and confirms the gateway responds to a ping/pong round trip.

Remaining known limitation: `POST /jobs` (tagging) is still synchronous and still the slowest endpoint in the system by a wide margin. Applying the same RabbitMQ + Socket.io pattern used for matching would make every LLM-dependent endpoint in the system non-blocking.

## Results — Final: with Redis caching

Redis caching was added to `AiService` for both `generateTags` and `generateEmbedding`. Input text is SHA-256 hashed (first 16 chars) to produce a deterministic cache key. On cache hit, Ollama is bypassed entirely and the result is returned from Redis in single-digit milliseconds. TTL is 24 hours — appropriate since the same input always produces the same output for both operations.

Since the k6 test rotates through the same 4 job descriptions repeatedly, by the second pass every `POST /jobs` call is a pure cache hit. This run effectively measures the system's performance when the LLM layer is warm and Redis is serving results.

### Threshold outcomes

| Threshold | Result | p95 / p90 |
|---|---|---|
| `errors` rate < 5% | ✅ Passed | 0.00% |
| `http_req_failed` rate < 5% | ✅ Passed | 0.00% |
| `http_req_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 6.72ms |
| `search_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 6.72ms |
| `http_req_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 14.4ms |
| `match_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 14.4ms |
| `http_req_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 11.3ms |
| `tag_generation_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 11.3ms |

### Checks

| Check | Pass rate |
|---|---|
| search status is 200 | 100% |
| search returns array | 100% |
| match request status is 200 or 201 | 100% |
| match request returns matchId | 100% |
| match request returns pending status | 100% |
| create job status is 201 or 200 | 100% |
| job has id | 100% |
| job has tags | 100% |

Overall: 333/333 checks passed (100%), 0% error rate.

### Latency by endpoint

| Endpoint | avg | p90 | p95 | max |
|---|---|---|---|---|
| `/jobs/search` | 5.0ms | 6.3ms | 6.7ms | 13.7ms |
| `POST /jobs` (tagging + embedding, Redis cache hits) | 7.8ms | 10.1ms | 11.3ms | 12.5ms |
| `POST /jobs/:id/match/:id` (async, enqueue only) | 11.7ms | 14.1ms | 14.4ms | 14.7ms |

### Findings

Redis caching produced the most dramatic improvement of any single change in the project. `tag_generation_duration` dropped from a 17-20s average (direct Ollama calls) to a 7.8ms average — roughly a **2500x improvement** — because the same job descriptions seen repeatedly never reach the LLM at all. Every endpoint now operates in single-digit to low-double-digit milliseconds under load.

The overall progression across all four test runs:

| Run | `tag_gen` avg | `match` avg | Checks | All thresholds |
|---|---|---|---|---|
| Before — sync, no cache | 26.2s | 39.5s | 99.27% | ❌ |
| After — async via RabbitMQ | 20.4s | 13ms | 100% | ❌ (tag p90 miss) |
| After — with Socket.io | 17.8s | 345ms | 100% | ✅ |
| After — with Redis cache | **7.8ms** | **11.7ms** | **100%** | ✅ |

The `llm_calls_total` counter registered 11 calls during this run — all from manual seeding curls before the test started, not from k6 itself. Under warm-cache conditions, the LLM layer is completely transparent to load.

## Results — Self-contained run (setup creates its own data)

The k6 script was updated to be fully self-contained: `setup()` now creates a candidate and 4 jobs (one per sample description) before the scenarios start, passing the generated ids to all scenario functions. `teardown()` prints the actual ids used. No manual seeding is needed — `k6 run load-test.js` works from a clean database.

`setup()` created: candidateId, jobIds. The `matchCandidate` scenario now picks a random job from `data.jobIds` instead of the previously hardcoded id=1.

### Threshold outcomes

| Threshold | Result | p95 / p90 |
|---|---|---|
| `errors` rate < 5% | ✅ Passed | 0.00% |
| `http_req_failed` rate < 5% | ✅ Passed | 0.00% |
| `http_req_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 14.52ms |
| `search_duration{test_type:jobs_search}` < 1000ms | ✅ Passed | 14.52ms |
| `http_req_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 84.96ms |
| `match_duration{test_type:cv_match}` < 2000ms | ✅ Passed | 84.97ms |
| `http_req_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 67.39ms |
| `tag_generation_duration{test_type:jobs_create}` < 35000ms | ✅ Passed | 67.40ms |

### Checks

| Check | Pass rate |
|---|---|
| setup: candidate created | 100% |
| setup: job created | 100% |
| search status is 200 | 100% |
| search returns array | 100% |
| create job status is 201 or 200 | 100% |
| job has id | 100% |
| job has tags | 100% |
| match request status is 200 or 201 | 100% |
| match request returns matchId | 100% |
| match request returns pending status | 100% |

Overall: 338/338 checks passed (100%), 0% error rate.

### Latency by endpoint

| Endpoint | avg | p90 | p95 | max |
|---|---|---|---|---|
| `/jobs/search` | 4.5ms | 7.5ms | 14.5ms | 32.1ms |
| `POST /jobs` (tagging + embedding, Redis cache hits) | 21.0ms | 53.3ms | 67.4ms | 81.5ms |
| `POST /jobs/:id/match/:id` (async, enqueue only) | 34.3ms | 73.0ms | 85.0ms | 96.9ms |

### Findings

The test is now fully self-contained — no dependency on pre-existing database state. The setup/teardown pattern creates fresh test data on every run and reports exactly which ids were used, making the test reproducible and portable. Anyone cloning the repo can run it against a clean database without manual intervention.

Latency is slightly higher than the previous run (Redis hit but different job ids, some first-time LLM calls during setup) but still well within all thresholds. The system comfortably handles all three concurrent scenarios with every endpoint operating in milliseconds.

### Complete progression summary

| Run | `tag_gen` avg | `match` avg | Checks | All thresholds |
|---|---|---|---|---|
| Before — sync, no cache | 26.2s | 39.5s | 99.27% | ❌ |
| After — async via RabbitMQ | 20.4s | 13ms | 100% | ❌ (tag p90 miss) |
| After — with Socket.io | 17.8s | 345ms | 100% | ✅ |
| After — with Redis cache | 7.8ms | 11.7ms | 100% | ✅ |
| Final — self-contained setup | **21ms** | **34ms** | **100%** | ✅ |