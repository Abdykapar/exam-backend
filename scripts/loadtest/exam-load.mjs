#!/usr/bin/env node
/**
 * Load test: many guests join one exam at about the same time, answer every
 * question and submit, sending the same requests as the real exam page
 * (exam info, join, /auth/me, start, attempt list, answer saves or "next",
 * heartbeats when proctored, submit). It retries the way the page does
 * (network errors, 408, 429, 5xx, with backoff) and reports
 * per-request timings and status codes.
 *
 * Run it ON THE SERVER against the API's own port, so each simulated student
 * gets its own address through X-Forwarded-For (the API trusts that header only
 * from loopback). From outside, Caddy replaces the header and every student
 * shares one IP, so the 60/min guest join limit would block the test.
 *
 *   node exam-load.mjs --exam <examId> --password <pw> --students 5      # smoke run first
 *   node exam-load.mjs --exam <examId> --password <pw> --students 600 --ramp 30 --think 15
 *
 * The exam title must contain LOADTEST, so a real exam can't be used by mistake.
 * Guests are named "Load Test 1..N"; remove them, their attempts and the exam with cleanup.mjs.
 *
 * Options:
 *   --api       API base URL (default http://127.0.0.1:5000/api)
 *   --web       Site URL for the page loads (HTML and /_next/static files), e.g.
 *               https://bilim.biz; empty to skip (default https://bilim.biz)
 *   --students  how many guests (default 600)
 *   --ramp      seconds over which they arrive (default 30; 0 = all at once)
 *   --think     average seconds per question (default 15; each is 0.5x to 1.5x)
 *   --first     first guest number, to run a second batch next to a first (default 1)
 *   --out       JSON report path (default loadtest-<time>.json)
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    exam: { type: 'string' },
    password: { type: 'string', default: '' },
    api: { type: 'string', default: 'http://127.0.0.1:5000/api' },
    web: { type: 'string', default: 'https://bilim.biz' },
    students: { type: 'string', default: '600' },
    ramp: { type: 'string', default: '30' },
    think: { type: 'string', default: '15' },
    first: { type: 'string', default: '1' },
    out: { type: 'string', default: `loadtest-${new Date().toISOString().replace(/[:.]/g, '-')}.json` },
  },
});
if (!opt.exam) {
  console.error('Usage: node exam-load.mjs --exam <examId> --password <pw> [--students 600] [--ramp 30] [--think 15]');
  process.exit(2);
}
const API = opt.api.replace(/\/$/, '');
const WEB = opt.web.replace(/\/$/, '');
const STUDENTS = Number(opt.students);
const RAMP_MS = Number(opt.ramp) * 1000;
const THINK_MS = Number(opt.think) * 1000;
const FIRST = Number(opt.first);
const SAVE_DEBOUNCE_MS = 1200; // as the page's answerSync
const HEARTBEAT_MS = 10_000; // as useExamProctor
const MAX_TRIES = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);

// ---- stats ----
/** name -> { latencies: number[], codes: {code: count}, retries } */
const stats = new Map();
const windowLat = [];
let windowErrors = 0;
let windowReqs = 0;
function record(name, ms, code) {
  let s = stats.get(name);
  if (!s) stats.set(name, (s = { latencies: [], codes: {}, retries: 0 }));
  s.latencies.push(ms);
  s.codes[code] = (s.codes[code] ?? 0) + 1;
  windowLat.push(ms);
  windowReqs++;
  if (code === 'net' || code >= 500 || code === 429 || code === 408) windowErrors++;
}
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);

const state = { waiting: STUDENTS, joining: 0, inExam: 0, finished: 0, failed: 0 };
const failures = [];

// ---- requests, retried like the exam page does ----
const isRetryable = (code) => code === 'net' || code === 408 || code === 429 || code >= 500;
const retryDelay = (n) => {
  const cap = Math.min(30_000, 1000 * 2 ** (n - 1));
  return rand(cap / 2, cap);
};

async function call(name, url, { method = 'GET', body, token, ip, raw = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    const t0 = performance.now();
    let code;
    try {
      const res = await fetch(url, {
        method,
        headers: {
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...(token && { authorization: `Bearer ${token}` }),
          ...(ip && { 'x-forwarded-for': ip }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      const text = await res.text();
      code = res.status;
      record(name, performance.now() - t0, code);
      if (res.ok) return raw ? text : text ? JSON.parse(text) : {};
      if (!isRetryable(code) || attempt >= MAX_TRIES) {
        const err = new Error(`${name} ${code}: ${text.slice(0, 200)}`);
        err.status = code;
        throw err;
      }
    } catch (e) {
      if (e.status) throw e;
      code = 'net';
      record(name, performance.now() - t0, code);
      if (attempt >= MAX_TRIES) throw new Error(`${name}: ${e.message}`);
    }
    stats.get(name).retries++;
    await sleep(retryDelay(attempt));
  }
}

// ---- web pages: HTML plus the scripts and styles it links (a first visit has no cache) ----
async function loadPage(path, ip, seen) {
  if (!WEB) return;
  const html = await call('web page', WEB + path, { ip, raw: true });
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+)"/g)].map((m) => m[1]))];
  await Promise.all(
    assets.filter((a) => !seen.has(a)).map((a) => (seen.add(a), call('web static', WEB + a, { ip, raw: true }))),
  );
}

// ---- one student ----
function pickAnswer(q) {
  const n = q.options.length;
  if (q.type === 'multiple') {
    const picks = [...Array(n).keys()].filter(() => Math.random() < 0.5);
    return { questionIndex: q.index, selectedIndexes: picks.length ? picks : [0] };
  }
  return { questionIndex: q.index, selectedIndex: Math.floor(Math.random() * n) };
}

async function student(n) {
  const ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
  const seen = new Set();
  const examId = opt.exam;
  let heartbeat;
  let phase = 'joining';
  await sleep(RAMP_MS ? rand(0, RAMP_MS) : 0);
  state.waiting--;
  state.joining++;
  try {
    // Exam page with the join form
    await loadPage(`/exams/${examId}`, ip, seen);
    await call('GET exam', `${API}/exams/${examId}`, { ip });
    await sleep(rand(3000, 8000)); // typing a name and the password
    const joined = await call('POST join', `${API}/exams/${examId}/join`, {
      method: 'POST',
      ip,
      body: { firstName: 'Load', lastName: `Test ${n}`, password: opt.password },
    });
    const token = joined.token;

    // Take page: who am I, exam info, start, attempt list
    await loadPage(`/exams/${examId}/take`, ip, seen);
    await call('GET me', `${API}/auth/me`, { token, ip });
    const exam = (await call('GET exam', `${API}/exams/${examId}`, { token, ip })).data.exam;
    const proctored = exam.proctoring?.enabled;
    const view = (await call('POST start', `${API}/exams/${examId}/start`, {
      method: 'POST',
      token,
      ip,
      body: opt.password ? { password: opt.password } : {},
    })).data;
    const attemptId = view.attempt._id;
    state.joining--;
    state.inExam++;
    phase = 'inExam';
    await call('GET attempts', `${API}/attempts`, { token, ip });

    if (proctored) {
      const beat = () =>
        call('POST heartbeat', `${API}/exam/heartbeat`, { method: 'POST', token, ip, body: { attemptId } }).catch(() => {});
      heartbeat = setInterval(beat, HEARTBEAT_MS);
      beat();
    }

    const answers = new Map(view.attempt.answers.map((a) => [a.questionIndex, a]));
    let lastRev = 0;
    const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1));
    const perQuestion = view.attempt.perQuestionTiming;
    let questions = view.exam.questions;

    for (let i = view.attempt.currentQuestion ?? 0; i < questions.length; i++) {
      const q = questions[i];
      let think = rand(THINK_MS * 0.5, THINK_MS * 1.5);
      if (perQuestion) think = Math.min(think, (q.timeLimit - 3) * 1000);
      await sleep(Math.max(500, think));
      answers.set(q.index, pickAnswer(q));
      if (perQuestion) {
        const res = await call('POST next', `${API}/attempts/${attemptId}/next`, {
          method: 'POST',
          token,
          ip,
          body: { index: i, answers: [...answers.values()] },
        });
        // The next question's text arrives with each step; the last step returns the result
        if (res.data.attempt?.status !== 'in_progress') break;
        questions = res.data.exam.questions;
      } else {
        await sleep(SAVE_DEBOUNCE_MS);
        await call('PATCH answers', `${API}/attempts/${attemptId}/answers`, {
          method: 'PATCH',
          token,
          ip,
          body: { answers: [...answers.values()], rev: nextRev() },
        });
      }
    }
    if (!perQuestion) {
      await call('POST submit', `${API}/attempts/${attemptId}/submit`, {
        method: 'POST',
        token,
        ip,
        body: { answers: [...answers.values()], rev: nextRev() },
      });
    }
    state.inExam--;
    state.finished++;
  } catch (e) {
    state[phase]--;
    state.failed++;
    failures.push({ student: n, error: String(e.message ?? e) });
  } finally {
    clearInterval(heartbeat);
  }
}

// ---- report ----
function summary() {
  const rows = [...stats].map(([name, s]) => {
    const sorted = [...s.latencies].sort((a, b) => a - b);
    return {
      request: name,
      count: sorted.length,
      p50: Math.round(pct(sorted, 50)),
      p95: Math.round(pct(sorted, 95)),
      p99: Math.round(pct(sorted, 99)),
      max: Math.round(sorted.at(-1) ?? 0),
      retries: s.retries,
      codes: Object.entries(s.codes).map(([c, k]) => `${c}×${k}`).join(' '),
    };
  });
  return rows;
}

const started = Date.now();
function progress() {
  const sorted = windowLat.splice(0).sort((a, b) => a - b);
  const secs = Math.round((Date.now() - started) / 1000);
  console.log(
    `${String(secs).padStart(5)}s  waiting ${state.waiting}  joining ${state.joining}  in exam ${state.inExam}  ` +
      `finished ${state.finished}  failed ${state.failed}  |  ${(windowReqs / 5).toFixed(1)} req/s  ` +
      `p95 ${Math.round(pct(sorted, 95))} ms  errors ${windowErrors}`,
  );
  windowReqs = 0;
  windowErrors = 0;
}

function finish() {
  clearInterval(ticker);
  progress();
  const rows = summary();
  console.log('\nTimes in ms (every try, retries included):');
  console.table(rows);
  console.log(`Students: ${state.finished} finished, ${state.failed} failed, ${state.inExam + state.joining + state.waiting} unfinished`);
  for (const f of failures.slice(0, 20)) console.log(`  Load Test ${f.student}: ${f.error}`);
  if (failures.length > 20) console.log(`  ... and ${failures.length - 20} more (see the report file)`);
  writeFileSync(
    opt.out,
    JSON.stringify({ options: opt, startedAt: new Date(started), seconds: (Date.now() - started) / 1000, state, rows, failures }, null, 2),
  );
  console.log(`Report: ${opt.out}`);
}

// ---- preflight: the exam exists, is a test exam, and the password works ----
const pre = await call('GET exam', `${API}/exams/${opt.exam}`).catch((e) => {
  console.error(`Exam not found or not published: ${e.message}`);
  process.exit(1);
});
const examInfo = pre.data.exam;
if (!/LOADTEST/.test(examInfo.title)) {
  console.error(`Refusing: the exam title "${examInfo.title}" doesn't contain LOADTEST.`);
  process.exit(1);
}
console.log(
  `Exam "${examInfo.title}": ${examInfo.questionCount} questions, ` +
    `${examInfo.perQuestionTiming ? 'per-question timing' : `${examInfo.duration} min`}, ` +
    `proctoring ${examInfo.proctoring?.enabled ? 'on' : 'off'}.`,
);
console.log(`${STUDENTS} students arriving over ${RAMP_MS / 1000}s, about ${THINK_MS / 1000}s per question. Ctrl+C stops and reports.\n`);
stats.clear();

const ticker = setInterval(progress, 5000);
process.on('SIGINT', () => {
  finish();
  process.exit(130);
});
await Promise.all(Array.from({ length: STUDENTS }, (_, i) => student(FIRST + i)));
finish();
