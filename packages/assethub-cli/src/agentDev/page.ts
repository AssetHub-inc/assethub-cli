// The viewer's markup and styles. Static: nothing from a session is ever put
// into this text. Colors are roles with their own light and dark values;
// status colors always come with a symbol and a word.

export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>AssetHub agent activity</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/style.css">
<script type="module" src="/viewer.js"></script>
</head>
<body>
<header>
  <div class="bar">
    <div>
      <h1>Agent activity</h1>
      <p id="session" class="muted">AssetHub</p>
    </div>
    <div id="status" class="status" data-tone="idle" role="status"><span class="dot" aria-hidden="true"></span><span id="status-text">Connecting…</span></div>
  </div>
</header>
<main>
  <p id="help" class="callout" hidden></p>
  <p id="skipped" class="callout" hidden></p>
  <dl class="tiles">
    <div><dt>Turns</dt><dd id="turns">0</dd></div>
    <div><dt>Tool calls</dt><dd id="tools">0</dd></div>
    <div id="failures-tile"><dt>Failures</dt><dd id="failures">0</dd></div>
    <div><dt>Time covered</dt><dd id="span">–</dd></div>
  </dl>
  <section id="strip-section" class="strip-section" hidden>
    <div class="strip-heading">
      <h2 id="strip-title">Tool calls</h2>
      <div class="legend"><span><i class="mark" data-state="done"></i>Done</span><span><i class="mark" data-state="failed"></i>Failed</span><span><i class="mark" data-state="running"></i>Running</span><span><i class="mark" data-state="no-result"></i>No result</span></div>
    </div>
    <div id="strip" class="strip" role="toolbar" aria-labelledby="strip-title"></div>
  </section>
  <div class="controls">
    <label><input type="checkbox" id="failures-only"> Failures only</label>
    <label><input type="checkbox" id="follow" checked> Follow new activity</label>
  </div>
  <p id="empty" class="empty">No activity yet. Prompts, replies and tool calls appear here as the agent works.</p>
  <div id="timeline" data-filter="all"></div>
</main>
<footer class="muted">This recording stays on this computer: assethub agent dev uploads nothing. Session hooks you set up separately can still upload this session. Recognised secrets are masked, but masking cannot catch everything.</footer>
<noscript>This page needs JavaScript.</noscript>
</body>
</html>
`

export const PAGE_STYLE = `:root {
  color-scheme: light dark;
  --page: #f9f9f7;
  --surface: #fcfcfb;
  --ink: #0b0b0b;
  --ink-2: #52514e;
  --line: #e1e0d9;
  --neutral-mark: #898781;
  --accent: #2a78d6;
  --good: #0ca30c;
  --warning: #fab219;
  --critical: #d03b3b;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #0d0d0d;
    --surface: #1a1a19;
    --ink: #ffffff;
    --ink-2: #c3c2b7;
    --line: #2c2c2a;
    --accent: #3987e5;
  }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--page); color: var(--ink); font: 15px/1.5 system-ui, sans-serif; }
header { position: sticky; top: 0; z-index: 1; background: var(--surface); border-bottom: 1px solid var(--line); }
.bar, main, footer { max-width: 960px; margin: 0 auto; padding: 12px 20px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
h1 { font-size: 17px; margin: 0; }
h2 { font-size: 14px; margin: 0; }
p { margin: 0; }
.muted, .label, .time, dt { color: var(--ink-2); font-size: 13px; }
.status { display: flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px; font-size: 13px; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--neutral-mark); }
.status[data-tone="good"] .dot { background: var(--good); }
.status[data-tone="warning"] .dot { background: var(--warning); border-radius: 0; }
.callout { background: var(--surface); border: 1px solid var(--line); border-left: 4px solid var(--warning); border-radius: 4px; padding: 10px 14px; margin-bottom: 12px; }
.tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 8px 0 16px; }
.tiles > div { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
.tiles dd { margin: 0; font-size: 24px; font-weight: 600; overflow-wrap: anywhere; }
.tiles [data-tone="critical"] { border-color: var(--critical); }
.tiles [data-tone="critical"] dt::before { content: "✕ "; color: var(--critical); }
.strip-section { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; }
.strip-heading { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.legend { display: flex; flex-wrap: wrap; gap: 14px; color: var(--ink-2); font-size: 13px; }
.legend span { display: inline-flex; align-items: center; gap: 6px; }
.strip { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 2px; max-height: 110px; overflow: auto; }
.strip .mark { cursor: pointer; padding: 0; width: 24px; height: 26px; background: transparent; border: 0; display: grid; place-items: end center; }
.strip .mark::before { content: ""; width: 10px; height: 14px; border-radius: 2px; background: var(--neutral-mark); }
.strip .mark[data-state="failed"]::before { height: 24px; background: var(--critical); }
.strip .mark[data-state="running"]::before { background: transparent; border: 2px solid var(--accent); }
.strip .mark[data-state="no-result"]::before { height: 4px; }
.strip .mark:focus-visible, .strip .mark:hover { outline: 2px solid var(--accent); outline-offset: -2px; }
.mark { display: inline-block; width: 8px; height: 14px; border-radius: 2px; background: var(--neutral-mark); }
.legend .mark[data-state="failed"] { height: 18px; background: var(--critical); }
.legend .mark[data-state="running"] { background: transparent; border: 2px solid var(--accent); }
.legend .mark[data-state="no-result"] { height: 4px; }
.controls { display: flex; flex-wrap: wrap; gap: 20px; margin: 16px 0; font-size: 14px; }
.controls label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.empty { color: var(--ink-2); text-align: center; padding: 48px 0; }
.turn { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; content-visibility: auto; contain-intrinsic-size: auto 240px; }
.turn-heading, .item-heading { display: flex; justify-content: space-between; gap: 12px; }
.prose { white-space: pre-wrap; overflow-wrap: anywhere; }
.prompt { font-weight: 600; margin: 6px 0 10px; }
.item { border-top: 1px solid var(--line); padding: 10px 0; }
.item[data-state="failed"] { border-left: 4px solid var(--critical); padding-left: 12px; }
summary { display: flex; align-items: baseline; gap: 10px; cursor: pointer; }
.state { flex: none; font-size: 13px; min-width: 76px; }
.tool-name { flex: none; font-weight: 600; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tool-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-2); font-family: ui-monospace, monospace; font-size: 13px; }
.time { flex: none; font-variant-numeric: tabular-nums; }
.text-block { margin-top: 10px; }
pre { margin: 4px 0; padding: 10px 12px; max-height: 320px; overflow: auto; background: var(--page); border: 1px solid var(--line); border-radius: 6px; font: 13px/1.45 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
#timeline[data-filter="failures"] .turn[data-failed="false"],
#timeline[data-filter="failures"] .item:not([data-state="failed"]) { display: none; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 640px) {
  .tiles { grid-template-columns: repeat(2, 1fr); }
  .tool-title { display: none; }
  summary { justify-content: space-between; }
}
`
