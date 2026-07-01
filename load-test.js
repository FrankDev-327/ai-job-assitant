import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

// Custom metrics
const errorRate = new Rate('errors');
const tagGenDuration = new Trend('tag_generation_duration');
const searchDuration = new Trend('search_duration');
const matchDuration = new Trend('match_duration');
const llmCallsTotal = new Counter('llm_calls_total'); // total requests that hit Ollama (tagging + matching)

const BASE_URL = 'http://localhost:3000';

export const options = {
  scenarios: {
    // Scenario 1: light traffic on search (cheap, fast)
    search_traffic: {
      executor: 'constant-vus',
      exec: 'searchJobs',
      vus: 5,
      duration: '30s',
    },
    // Scenario 2: heavier traffic on job creation (LLM tag + embedding gen)
    create_jobs: {
      executor: 'constant-arrival-rate',
      exec: 'createJob',
      rate: 2, // 2 requests per timeUnit
      timeUnit: '10s', // every 10s — LLM calls are slow, don't hammer it
      duration: '30s',
      preAllocatedVUs: 5,
      maxVUs: 10,
    },
    // Scenario 3: CV matching (most expensive — DB read x2 + LLM reasoning)
    cv_matching: {
      executor: 'constant-arrival-rate',
      exec: 'matchCandidate',
      rate: 1,
      timeUnit: '10s',
      duration: '30s',
      preAllocatedVUs: 3,
      maxVUs: 5,
      startTime: '5s', // stagger so it doesn't all hit at once
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    errors: ['rate<0.05'],

    // tag-scoped thresholds — each metric is filtered by the test_type tag
    // set when .add() is called, so failures point straight at the offending endpoint
    'search_duration{test_type:jobs_search}': ['p(95)<1000', 'p(90)<700'],
    'tag_generation_duration{test_type:jobs_create}': ['p(95)<35000', 'p(90)<30000'],
    'match_duration{test_type:cv_match}': ['p(95)<2000', 'p(90)<1500'], // async now — should be near-instant
    'http_req_duration{test_type:jobs_search}': ['p(95)<1000'],
    'http_req_duration{test_type:jobs_create}': ['p(95)<35000'],
    'http_req_duration{test_type:cv_match}': ['p(95)<2000'],
  },
};

const sampleDescriptions = [
  'Backend developer needed with NestJS, PostgreSQL, Docker and RabbitMQ experience.',
  'Frontend engineer with React, TypeScript and Tailwind CSS skills required.',
  'DevOps role focused on Kubernetes, CI/CD pipelines and AWS infrastructure.',
  'Full-stack developer comfortable with Node.js, React, and PostgreSQL.',
];

const searchQueries = [
  'backend role with microservices',
  'frontend developer react',
  'cloud infrastructure devops',
  'fullstack node developer',
];

// setup() runs once before all scenarios start.
// Creates a candidate and a set of jobs so the test is fully self-contained —
// no manual seeding needed before running.
export function setup() {
  // create candidate
  const candidateRes = http.post(
    `${BASE_URL}/candidates`,
    JSON.stringify({
      name: `k6 Test Candidate ${Date.now()}`,
      email: `k6-${Date.now()}@test.com`, // unique email to avoid conflicts on repeated runs
      cvText:
        'Backend developer with 6 years experience in NestJS, TypeScript, PostgreSQL, Redis, RabbitMQ, Docker, and microservices architecture.',
    }),
    { headers: { 'Content-Type': 'application/json' } },
  );

  const candidate = JSON.parse(candidateRes.body);

  check(candidateRes, {
    'setup: candidate created': (r) => r.status === 200 || r.status === 201,
  });

  // create a set of jobs to search/match against
  const jobIds = [];
  for (const description of sampleDescriptions) {
    const jobRes = http.post(
      `${BASE_URL}/jobs`,
      JSON.stringify({ title: 'Test Job', company: 'k6 Co', description }),
      { headers: { 'Content-Type': 'application/json' }, timeout: '60s' },
    );

    check(jobRes, {
      'setup: job created': (r) => r.status === 200 || r.status === 201,
    });

    const job = JSON.parse(jobRes.body);
    if (job.id) jobIds.push(job.id);
  }

  console.log(`Setup complete — candidateId: ${candidate.id}, jobIds: ${jobIds}`);

  return {
    candidateId: candidate.id,
    jobIds,
    startedAt: new Date().toISOString(),
  };
}

export function searchJobs() {
  group('Jobs - Search', () => {
    const query = searchQueries[Math.floor(Math.random() * searchQueries.length)];
    const res = http.get(`${BASE_URL}/jobs/search?q=${encodeURIComponent(query)}`, {
      tags: { test_type: 'jobs_search' },
    });

    const ok = check(res, {
      'search status is 200': (r) => r.status === 200,
      'search returns array': (r) => {
        try {
          return Array.isArray(JSON.parse(r.body));
        } catch {
          return false;
        }
      },
    });

    errorRate.add(!ok);
    searchDuration.add(res.timings.duration, { test_type: 'jobs_search' });
  });

  sleep(1);
}

export function createJob() {
  group('Jobs - Create (LLM tagging + embedding)', () => {
    const description = sampleDescriptions[Math.floor(Math.random() * sampleDescriptions.length)];

    const payload = JSON.stringify({
      title: 'Load Test Job',
      company: 'k6 Testing Co',
      description,
    });

    const res = http.post(`${BASE_URL}/jobs`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: '45s', // LLM calls can be slow
      tags: { test_type: 'jobs_create' },
    });

    const ok = check(res, {
      'create job status is 201 or 200': (r) => r.status === 200 || r.status === 201,
      'job has id': (r) => {
        try {
          return JSON.parse(r.body).id !== undefined;
        } catch {
          return false;
        }
      },
      'job has tags': (r) => {
        try {
          return Array.isArray(JSON.parse(r.body).tags);
        } catch {
          return false;
        }
      },
    });

    errorRate.add(!ok);
    tagGenDuration.add(res.timings.duration, { test_type: 'jobs_create' });
    llmCallsTotal.add(1, { endpoint: 'tag_generation' });
  });

  sleep(2);
}

export function matchCandidate(data) {
  group('Candidates - CV Match (RAG, async)', () => {
    // use ids created in setup() instead of hardcoded values
    const jobId = data.jobIds[Math.floor(Math.random() * data.jobIds.length)];
    const candidateId = data.candidateId;

    const res = http.post(`${BASE_URL}/jobs/${jobId}/match/${candidateId}`, null, {
      timeout: '5s', // should be fast now — no LLM call blocking the request
      tags: { test_type: 'cv_match' },
    });

    const ok = check(res, {
      'match request status is 200 or 201': (r) => r.status === 200 || r.status === 201,
      'match request returns matchId': (r) => {
        try {
          const body = JSON.parse(r.body);
          return typeof body.matchId === 'number';
        } catch {
          return false;
        }
      },
      'match request returns pending status': (r) => {
        try {
          const body = JSON.parse(r.body);
          return body.status === 'pending';
        } catch {
          return false;
        }
      },
    });

    errorRate.add(!ok);
    matchDuration.add(res.timings.duration, { test_type: 'cv_match' });
    llmCallsTotal.add(1, { endpoint: 'cv_match' });
  });

  sleep(3);
}

// teardown() runs once after all scenarios finish
export function teardown(data) {
  console.log('--- Load test finished ---');
  console.log(JSON.stringify(data, null, 2));
}