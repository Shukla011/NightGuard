const $ = (s) => document.querySelector(s);
const safe = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const paths = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  queue: 'm3 7 9-5 9 5-9 5z M3 12l9 5 9-5 M3 17l9 5 9-5',
  evidence: 'M12 2 4 5v6c0 5 4 8 8 11 4-3 8-6 8-11V5z M8.5 12l2.5 2.5 4.5-5',
  report: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
  arrow: 'M5 12h14 m-5-5 5 5-5 5',
  clock: 'M12 8v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  alert: 'm12 3 10 17H2z M12 9v4 M12 16v.2',
  git: 'M6 6v12 M7 16c7 0 10-3 10-9 M8 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M19 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0 M8 20a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  pulse: 'M2 12h4l3-8 5 16 3-8h5',
};
const icon = (k) =>
  '<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="' + paths[k] + '"/></svg>';
const views = {
  overview: 'Shift overview',
  queue: 'Repair queue',
  evidence: 'Evidence',
  report: 'Morning report',
};
const title = (s) =>
  s
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase());
const timestamp = (s) =>
  s
    ? new Date(s).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '—';
const duration = (n) =>
  n < 60000
    ? Math.floor(n / 1000) + 's'
    : n < 3600000
      ? Math.floor(n / 60000) + 'm'
      : (n / 3600000).toFixed(1) + 'h';
let data,
  view = 'overview',
  filter = '',
  query = '',
  activeJob = '',
  artifact = '',
  generation = 0;
const badge = (j) =>
  '<span class="pill ' +
  safe(j.outcome || 'pending') +
  '">' +
  safe(j.outcome === 'verified' ? 'Verified' : title(j.outcome || j.stage)) +
  '</span>';
const subhead = (name, caption, button = '') =>
  '<div class="pagehead"><div><h1>' +
  name +
  '</h1><p>' +
  caption +
  '</p></div>' +
  button +
  '</div>';
const link = (to, label) =>
  '<a class="link" href="#' + to + '">' + label + ' ' + icon('arrow') + '</a>';
function rows(list, full = false) {
  if (!list.length) return '<p class="empty">No repairs match this view.</p>';
  return (
    '<div class="tablewrap"><table class="' +
    (full ? 'wide-table' : '') +
    '"><thead><tr><th>Repair job</th><th>Outcome</th>' +
    (full ? '<th>Attempts</th><th>Baseline</th>' : '') +
    '<th>Run</th></tr></thead><tbody>' +
    list
      .map(
        (j) =>
          '<tr><td><button class="rowbtn" data-job="' +
          safe(j.id) +
          '">' +
          safe(j.title) +
          '</button><div class="sub">' +
          safe(j.id) +
          '</div></td><td>' +
          badge(j) +
          '</td>' +
          (full
            ? '<td>' + j.attempt + '</td><td class="mono">' + safe(j.baseSha.slice(0, 8)) + '</td>'
            : '') +
          '<td class="mono">#' +
          safe(j.runId) +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}
function stream(ev) {
  return ev.length
    ? '<ol class="stream">' +
        ev
          .map(
            (e) =>
              '<li><i class="' +
              (['VERIFIED', 'PR_CREATED'].includes(e.stage)
                ? 'green'
                : ['BLOCKED', 'PATCH_REJECTED', 'ESCALATED'].includes(e.stage)
                  ? 'amber'
                  : '') +
              '"></i><div><b>' +
              safe(title(e.stage)) +
              '</b> <time>' +
              timestamp(e.at) +
              '</time><p>' +
              safe(e.message) +
              '</p></div></li>',
          )
          .join('') +
        '</ol>'
    : '<p class="empty">Waiting for worker events.</p>';
}
function activity(r) {
  const sh = r.shift,
    events = data.events.filter((e) => sh && e.at >= sh.start && (!sh.end || e.at <= sh.end));
  const start = Date.parse(sh?.start) || Date.now(),
    end = Date.parse(sh?.last) || start + 1,
    bins = Array(36).fill(0);
  for (const e of events)
    bins[
      Math.min(
        35,
        Math.max(0, Math.floor(((Date.parse(e.at) - start) / Math.max(1, end - start)) * 36)),
      )
    ]++;
  const max = Math.max(1, ...bins),
    pt = bins.map((n, i) => [(i * 600) / 35, 82 - (n / max) * 69]),
    line = pt.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join(' ');
  const grid =
    [12, 35, 58, 82].map((y) => '<path d="M0 ' + y + 'H600"/>').join('') +
    Array.from({ length: 13 }, (_, i) => '<path d="M' + i * 50 + ' 0V87"/>').join('');
  const state = !sh
    ? 'Awaiting a shift'
    : sh.interrupted
      ? 'Shift interrupted'
      : sh.end
        ? 'Shift complete'
        : Date.now() - Date.parse(sh.last) > 60000
          ? 'Worker last seen'
          : 'Shift in progress';
  return (
    '<section class="panel telemetry" aria-label="Shift telemetry"><div><div class="eyebrow">' +
    icon('pulse') +
    ' Shift telemetry</div><h2>' +
    state +
    '</h2><p>' +
    r.counts.processed +
    ' processed · ' +
    r.counts.verified +
    ' ready for review</p><span class="chip">' +
    icon('clock') +
    ' Observed ' +
    duration(r.durationMs) +
    '</span></div><div class="chartarea"><div class="chartcap"><span>WORKFLOW ACTIVITY</span><span class="legend"><i></i> Events / interval</span></div><svg class="chart" viewBox="0 0 600 88" preserveAspectRatio="none" role="img" aria-label="Distribution of ' +
    events.length +
    ' observed events over the shift"><defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#b8f174" stop-opacity=".34"/><stop offset="1" stop-color="#b8f174" stop-opacity=".01"/></linearGradient></defs><g stroke="#394533" stroke-width=".7" stroke-dasharray="2 4">' +
    grid +
    '</g><path d="' +
    line +
    ' L600 87H0Z" fill="url(#area)"/><path d="' +
    line +
    '" fill="none" stroke="#c5f291" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><div class="axis"><span>' +
    timestamp(sh?.start) +
    '</span><span>' +
    timestamp(sh?.last) +
    '</span></div></div></section>'
  );
}
function stats(r) {
  return (
    '<div class="stats">' +
    [
      ['Processed', r.counts.processed, 'Completed jobs', 'queue', ''],
      ['Verified', r.counts.verified, 'Ready for review', 'evidence', 'green'],
      [
        'Needs attention',
        r.counts.escalated + r.counts.blocked + r.counts.failed,
        'Blocked or escalated',
        'alert',
        'amber',
      ],
      ['Recoveries', r.counts.recoveries, 'Checkpoint resumes', 'pulse', ''],
    ]
      .map(
        ([k, v, s, i, c]) =>
          '<div class="stat"><div class="tag">' +
          k +
          icon(i) +
          '</div><output class="' +
          c +
          '">' +
          v +
          '</output><small>' +
          s +
          '</small></div>',
      )
      .join('') +
    '</div>'
  );
}
function overview() {
  const r = data.report,
    day = r.shift
      ? new Date(r.shift.start).toLocaleDateString([], {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : 'No shift recorded';
  return (
    subhead(
      'Shift overview',
      safe(data.repo) + ' &nbsp; / &nbsp; ' + day,
      '<a class="primary" href="#report">' + icon('report') + ' Morning report</a>',
    ) +
    activity(r) +
    stats(r) +
    '<div class="cols"><section class="panel"><div class="panelhead"><h2>Repair queue</h2>' +
    link('queue', 'View all') +
    '</div>' +
    rows(data.jobs.slice(0, 5)) +
    '</section><section class="panel"><div class="panelhead"><h2>Activity stream</h2><span class="mono">LATEST</span></div>' +
    stream(data.events.slice(0, 5)) +
    '</section></div>'
  );
}
function queue() {
  return (
    subhead('Repair queue', 'Inspect failed CI runs and the decision for each candidate.') +
    '<section class="panel"><div class="panelhead"><h2>Jobs <span class="mono">' +
    data.jobs.length +
    '</span></h2></div><div class="controls pad"><input id="query" aria-label="Find a repair" placeholder="Find a repair…" value="' +
    safe(query) +
    '"><select id="filter" aria-label="Filter by outcome">' +
    ['', 'verified', 'blocked', 'escalated', 'failed', 'pending']
      .map(
        (x) =>
          '<option value="' +
          x +
          '" ' +
          (x === filter ? 'selected' : '') +
          '>' +
          title(x || 'All outcomes') +
          '</option>',
      )
      .join('') +
    '</select></div><div id="results"></div></section>'
  );
}
function filtered() {
  return data.jobs.filter(
    (j) =>
      (!filter || (j.outcome || 'pending') === filter) &&
      [j.title, j.id, j.runId].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
}
function evidence() {
  return (
    subhead('Evidence', 'Inspect commit-bound checks, patch diffs and artifact digests.') +
    '<section class="panel"><div class="panelhead"><h2>Job records</h2></div><div class="stack pad">' +
    data.jobs
      .map(
        (j) =>
          '<button data-job="' +
          safe(j.id) +
          '"><span><b>' +
          safe(j.title) +
          '</b><span class="sub"> · ' +
          safe(j.id) +
          '</span></span>' +
          badge(j) +
          '</button>',
      )
      .join('') +
    (data.jobs.length ? '' : '<p class="empty">No job records yet.</p>') +
    '</div></section>'
  );
}
function handover() {
  const r = data.report,
    sh = r.shift;
  return (
    subhead(
      'Morning report',
      'Observed outcomes and next actions for the latest shift.',
      '<a class="primary" download="morning-report.md" href="/api/reports/latest.md">' +
        icon('report') +
        ' Export report</a>',
    ) +
    stats(r) +
    '<section class="panel contentpanel"><h2>Shift summary</h2><p class="reportintro">' +
    safe(data.repo) +
    ' · ' +
    timestamp(sh?.start) +
    ' – ' +
    timestamp(sh?.last) +
    ' · ' +
    duration(r.durationMs) +
    ' observed</p><div class="stagegrid"><span>' +
    r.counts.discovered +
    ' discovered</span><span>' +
    r.counts.rejected +
    ' rejected proposals</span><span>' +
    (sh?.polls || 0) +
    ' polls</span><span>' +
    (sh?.errors || 0) +
    ' poll errors</span></div></section><section class="panel contentpanel"><h2>Maintainer actions</h2><div class="stack">' +
    r.actions
      .map(
        (a) =>
          '<button data-job="' +
          safe(a.job) +
          '"><span><b>' +
          safe(a.title) +
          '</b><br><span class="mono">' +
          safe(a.action) +
          '</span></span>' +
          icon('arrow') +
          '</button>',
      )
      .join('') +
    (r.actions.length ? '' : '<p>No jobs in this shift.</p>') +
    '</div></section>'
  );
}
function render() {
  if (!data) return;
  const key = location.hash.slice(1);
  view = Object.hasOwn(views, key) ? key : 'overview';
  $('#crumb').textContent = views[view];
  document.title = 'NightGuard · ' + views[view];
  $('#mode').textContent = data.mode === 'fixture' ? 'Local rehearsal' : 'Live repository';
  $('#nav').innerHTML = Object.entries(views)
    .map(
      ([k, v]) =>
        '<a class="navlink ' +
        (k === view ? 'active' : '') +
        '" aria-label="' +
        v +
        '" ' +
        (k === view ? 'aria-current="page"' : '') +
        ' href="#' +
        k +
        '">' +
        icon(k) +
        '<span>' +
        v +
        '</span></a>',
    )
    .join('');
  $('#content').innerHTML =
    { overview, queue, evidence, report: handover }[view]() +
    '<div class="screenfoot">' +
    (data.mode === 'fixture'
      ? 'Controlled fixtures · Local draft receipts and quality gates'
      : 'Live evidence · Draft pull requests require maintainer review') +
    '</div>';
  if (view === 'queue') $('#results').innerHTML = rows(filtered(), true);
}
async function get(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error('Evidence is unavailable');
  return r.json();
}
async function load() {
  data = await get('/api/state');
  render();
}
const drawer = $('#drawer');
async function detail(id) {
  const token = ++generation;
  activeJob = id;
  artifact = '';
  if (!drawer.open) drawer.showModal();
  $('#detail').innerHTML =
    '<button class="button drawerclose" data-close>Close ×</button><p>Loading evidence…</p>';
  try {
    const j = await get('/api/jobs/' + id),
      c = j.artifacts.some((a) => a.name === 'certificate.json')
        ? await get('/api/jobs/' + id + '/certificate')
        : {};
    if (token !== generation || !drawer.open) return;
    const checks = [
      ['Before', c.baseline?.baseline],
      ['Regression', c.checks?.regression],
      ['Full suite', c.checks?.suite],
      ['Quality gate', c.gate?.status],
    ];
    $('#detail').innerHTML =
      '<div class="rowline"><span class="eyebrow">Job evidence</span><button class="button" data-close>Close ×</button></div><h2>' +
      safe(j.title) +
      '</h2><div class="detailmeta">' +
      safe(j.id) +
      ' · Run #' +
      safe(j.runId) +
      '</div><p>' +
      badge(j) +
      '</p><div class="checklist">' +
      checks
        .map(([k, v]) => '<div><span>' + k + '</span><b>' + safe(v || 'Unavailable') + '</b></div>')
        .join('') +
      '</div><div class="box">Baseline <span class="mono">' +
      safe(j.baseSha) +
      '</span><br>Candidate <span class="mono">' +
      safe(j.candidate || '—') +
      '</span></div>' +
      (j.reason ? '<p>' + safe(j.reason) + '</p>' : '') +
      (j.pr?.startsWith('https://github.com/')
        ? '<a class="primary" rel="noreferrer" href="' +
          safe(j.pr) +
          '">Open draft pull request ↗</a>'
        : '') +
      '<h3>Artifacts</h3><div class="stack">' +
      j.artifacts
        .map(
          (a) =>
            '<button data-file="' +
            safe(a.name) +
            '"><b>' +
            safe(a.name) +
            '</b><span class="mono">' +
            safe(a.digest.slice(0, 10)) +
            '</span></button>',
        )
        .join('') +
      '</div><div id="preview"></div><h3>Recorded timeline</h3>' +
      stream(j.events);
  } catch (e) {
    if (token === generation)
      $('#detail').innerHTML =
        '<button class="button" data-close>Close ×</button><p>' + safe(e.message) + '</p>';
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.hasAttribute('data-close')) {
    drawer.close();
    return;
  }
  if (b.dataset.job) {
    await detail(b.dataset.job);
    return;
  }
  if (b.dataset.file) {
    const file = b.dataset.file,
      job = activeJob;
    artifact = file;
    const r = await fetch('/api/jobs/' + job + '/artifacts/' + encodeURIComponent(file));
    const text = await r.text();
    if (artifact !== file || activeJob !== job || !drawer.open) return;
    $('#preview').innerHTML =
      '<h3>' + safe(file) + '</h3><pre class="log">' + safe(text) + '</pre>';
    $('#preview').scrollIntoView({ block: 'nearest' });
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'query') {
    query = e.target.value;
    $('#results').innerHTML = rows(filtered(), true);
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'filter') {
    filter = e.target.value;
    $('#results').innerHTML = rows(filtered(), true);
  }
});
drawer.addEventListener('close', () => {
  generation++;
  activeJob = '';
});
window.addEventListener('hashchange', render);
try {
  await load();
  const eventUrl = new URL('/api/events', window.location.origin);
  const cursor = Number(data.events[0]?.seq);
  if (Number.isSafeInteger(cursor) && cursor > 0)
    eventUrl.searchParams.set('after', String(cursor));
  const events = new EventSource(eventUrl);
  let timer;
  events.onmessage = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        load().catch(() => {
          $('#mode').textContent = 'Connection lost';
        }),
      220,
    );
  };
} catch {
  $('#content').innerHTML =
    '<p class="empty">Could not load shift evidence. Refresh to reconnect.</p>';
}
