(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('check-form');
  const input = $('target-path');
  const runButton = $('run');
  const selfButton = $('self');
  const statusEl = $('status');
  const verdictCard = $('verdict');
  const verdictText = $('verdict-text');
  const targetLine = $('target-line');
  const deltaLine = $('delta-line');
  const emptyState = $('empty-state');
  const groupsEl = $('groups');
  const toolbar = $('toolbar');
  const searchInput = $('search');
  const onlyBlocking = $('only-blocking');
  const fullRepo = $('full-repo');
  const expandAll = $('expand-all');
  const exportButton = $('export');
  const historyBox = $('history');
  const historyList = $('history-list');
  const progressBox = $('progress');
  const progressTitle = $('progress-title');
  const progressCount = $('progress-count');
  const progressBar = $('progress-bar');
  const progressSteps = $('progress-steps');
  const helpModal = $('help');

  const LEVEL_ORDER = { red: 0, yellow: 1, info: 2 };
  const LEVEL_GLYPH = { red: '✕', yellow: '!', info: 'i' };
  const LEVEL_NAME = { red: '红档', yellow: '黄档', info: '信息' };
  const GROUP_ORDER = ['validator', 'manifest', 'readme', 'files', 'git'];
  const GROUP_NAME = {
    validator: '仓库校验器',
    manifest: '清单与版本',
    readme: 'README',
    files: '文件与测试',
    git: 'Git 状态',
  };
  const HISTORY_KEY = 'ship-check-history';
  const SNAPSHOT_KEY = 'ship-check-last';
  const THEME_KEY = 'ship-check-theme';
  const RING_C = 2 * Math.PI * 36;
  const STEPS = [
    { id: 'versions', title: '版本号与清单' },
    { id: 'catalog-icon', title: 'catalog 与图标' },
    { id: 'readme', title: 'README 小节与版本段位置' },
    { id: 'files', title: '冲突标记、测试与禁入文件' },
    { id: 'validator', title: '仓库校验器' },
    { id: 'git', title: 'Git 状态' },
  ];

  let currentResult = null;
  let activeFilter = 'all';
  let allExpanded = false;

  // ---------- theme ----------
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode */ }
  }
  applyTheme((() => {
    try { return localStorage.getItem(THEME_KEY) || 'dark'; } catch { return 'dark'; }
  })());
  $('theme-toggle').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  // ---------- history ----------
  function loadHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((p) => typeof p === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveHistory(path) {
    const next = [path, ...loadHistory().filter((p) => p !== path)].slice(0, 6);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    renderHistory();
  }

  function renderHistory() {
    const items = loadHistory();
    historyBox.hidden = items.length === 0;
    historyList.replaceChildren();
    for (const path of items) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'history-chip';
      chip.textContent = path.split('/').slice(-2).join('/');
      chip.title = path;
      chip.addEventListener('click', () => {
        input.value = path;
        void runCheck(path);
      });
      historyList.append(chip);
    }
  }

  // ---------- scoring ----------
  function scoreOf(result) {
    return Math.max(0, Math.min(100, 100 - result.counts.red * 15 - result.counts.yellow * 5));
  }

  function snapshotOf(result) {
    return { red: result.counts.red, yellow: result.counts.yellow, score: scoreOf(result) };
  }

  function readSnapshot(path) {
    try {
      const all = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) ?? '{}');
      return all && typeof all === 'object' ? all[path] ?? null : null;
    } catch {
      return null;
    }
  }

  function writeSnapshot(path, snap) {
    try {
      const all = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) ?? '{}');
      const entries = all && typeof all === 'object' ? Object.entries(all) : [];
      // Keep the snapshot store bounded: newest 20 paths only.
      const next = [[path, snap], ...entries.filter(([key]) => key !== path)].slice(0, 20);
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(Object.fromEntries(next)));
    } catch { /* private mode or quota */ }
  }

  // ---------- progress ----------
  function resetProgress() {
    progressBox.hidden = false;
    progressSteps.replaceChildren();
    for (const step of STEPS) {
      const li = document.createElement('li');
      li.className = 'step';
      li.dataset.id = step.id;
      li.textContent = step.title;
      progressSteps.append(li);
    }
    progressTitle.textContent = '准备中…';
    progressCount.textContent = `0 / ${STEPS.length}`;
    progressBar.style.width = '0%';
  }

  function markStep(id) {
    const index = STEPS.findIndex((s) => s.id === id);
    if (index === -1) return;
    for (const li of progressSteps.children) {
      const stepIndex = STEPS.findIndex((s) => s.id === li.dataset.id);
      li.classList.toggle('is-done', stepIndex < index);
      li.classList.toggle('is-active', stepIndex === index);
    }
    progressTitle.textContent = STEPS[index].title;
    progressCount.textContent = `${index + 1} / ${STEPS.length}`;
    progressBar.style.width = `${Math.round(((index + 1) / STEPS.length) * 100)}%`;
  }

  function finishProgress() {
    for (const li of progressSteps.children) {
      li.classList.add('is-done');
      li.classList.remove('is-active');
    }
    progressTitle.textContent = '完成';
    progressBar.style.width = '100%';
    setTimeout(() => { progressBox.hidden = true; }, 600);
  }

  // ---------- rendering ----------
  function findingElement(item) {
    const li = document.createElement('li');
    li.className = 'item item-' + item.level;
    li.dataset.level = item.level;
    li.dataset.text = `${item.title} ${item.detail} ${(item.evidence || []).join(' ')} ${item.fix || ''}`.toLowerCase();

    const head = document.createElement('div');
    head.className = 'item-head';
    const badge = document.createElement('span');
    badge.className = 'badge badge-' + item.level;
    badge.textContent = LEVEL_GLYPH[item.level] ?? '?';
    badge.setAttribute('aria-label', LEVEL_NAME[item.level] ?? item.level);
    const title = document.createElement('strong');
    title.textContent = item.title;
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = LEVEL_NAME[item.level] ?? item.level;
    head.append(badge, title, tag);

    const detail = document.createElement('p');
    detail.className = 'detail';
    detail.textContent = item.detail;
    li.append(head, detail);

    if (item.why) {
      const why = document.createElement('p');
      why.className = 'why';
      why.textContent = '为什么：' + item.why;
      li.append(why);
    }

    if (Array.isArray(item.evidence) && item.evidence.length > 0) {
      const details = document.createElement('details');
      details.className = 'evidence-box';
      if (item.level === 'red') details.open = true;
      const summary = document.createElement('summary');
      summary.textContent = `证据（${item.evidence.length} 条）`;
      const pre = document.createElement('pre');
      pre.textContent = item.evidence.join('\n');
      details.append(summary, pre);
      li.append(details);
    }

    if (item.fix) {
      const fixRow = document.createElement('div');
      fixRow.className = 'fix-row';
      const fixText = document.createElement('span');
      fixText.className = 'fix-text';
      fixText.textContent = '修复：' + item.fix;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'copy-btn';
      copy.textContent = '复制';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.fix);
          copy.textContent = '已复制';
        } catch {
          copy.textContent = '请手动选中';
        }
        setTimeout(() => { copy.textContent = '复制'; }, 1600);
      });
      fixRow.append(fixText, copy);
      li.append(fixRow);
    }
    return li;
  }

  function applyFilters() {
    if (!currentResult) return;
    const query = searchInput.value.trim().toLowerCase();
    const blockingOnly = onlyBlocking.checked;
    for (const node of groupsEl.querySelectorAll('.item')) {
      const level = node.dataset.level;
      const byChip = activeFilter === 'all' || level === activeFilter;
      const byQuery = query === '' || node.dataset.text.includes(query);
      const byBlocking = !blockingOnly || level === 'red' || level === 'yellow';
      node.hidden = !(byChip && byQuery && byBlocking);
    }
    for (const section of groupsEl.querySelectorAll('.group')) {
      const visible = section.querySelectorAll('.item:not([hidden])').length;
      section.hidden = visible === 0;
      const counter = section.querySelector('.group-count');
      if (counter) counter.textContent = String(visible);
    }
    for (const chip of document.querySelectorAll('.chip')) {
      chip.classList.toggle('is-active', chip.dataset.filter === activeFilter);
    }
    const nothing = groupsEl.querySelectorAll('.item:not([hidden])').length === 0;
    $('no-match').hidden = !nothing || !currentResult;
  }

  function render(result) {
    currentResult = result;
    const score = scoreOf(result);
    verdictCard.hidden = false;
    toolbar.hidden = false;
    emptyState.hidden = true;

    $('score-value').textContent = String(score);
    const ring = $('ring-fg');
    ring.style.strokeDashoffset = String(RING_C * (1 - score / 100));
    ring.style.stroke = result.counts.red > 0 ? 'var(--red)' : result.counts.yellow > 0 ? 'var(--yellow)' : 'var(--green)';
    verdictCard.dataset.tone = result.counts.red > 0 ? 'red' : result.counts.yellow > 0 ? 'yellow' : 'green';
    verdictText.textContent = result.verdict;
    $('count-red').textContent = String(result.counts.red);
    $('count-yellow').textContent = String(result.counts.yellow);
    $('count-info').textContent = String(result.counts.info);
    targetLine.textContent = result.targetDir
      + (result.pluginRel ? `　·　仓内 ${result.pluginRel}` : '')
      + (result.currentVersion ? `　·　版本 ${result.currentVersion}` : '')
      + (typeof result.durationMs === 'number' ? `　·　用时 ${(result.durationMs / 1000).toFixed(1)}s` : '');

    // Delta against the previous run of the same path.
    const previous = readSnapshot(result.targetDir);
    if (previous) {
      const diff = score - previous.score;
      deltaLine.hidden = false;
      deltaLine.dataset.dir = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
      deltaLine.textContent = diff === 0
        ? `与上次相同（${previous.score} 分）`
        : `较上次 ${diff > 0 ? '+' : ''}${diff} 分（上次 ${previous.score} 分，红 ${previous.red} 黄 ${previous.yellow}）`;
    } else {
      deltaLine.hidden = true;
    }
    writeSnapshot(result.targetDir, snapshotOf(result));

    groupsEl.replaceChildren();
    const noMatch = document.createElement('p');
    noMatch.id = 'no-match';
    noMatch.className = 'no-match';
    noMatch.hidden = true;
    noMatch.textContent = '当前筛选条件下没有结论。';
    groupsEl.append(noMatch);

    const grouped = new Map();
    for (const item of result.findings) {
      const key = GROUP_ORDER.includes(item.group) ? item.group : 'files';
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(item);
    }
    for (const key of GROUP_ORDER) {
      const items = grouped.get(key);
      if (!items || items.length === 0) continue;
      const section = document.createElement('section');
      section.className = 'group';
      const head = document.createElement('div');
      head.className = 'group-head';
      const title = document.createElement('h2');
      title.textContent = GROUP_NAME[key] ?? key;
      const count = document.createElement('span');
      count.className = 'group-count';
      count.textContent = String(items.length);
      head.append(title, count);
      const list = document.createElement('ul');
      list.className = 'results';
      const sorted = [...items].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
      for (const item of sorted) list.append(findingElement(item));
      section.append(head, list);
      groupsEl.append(section);
    }
    applyFilters();
  }

  // ---------- run ----------
  async function runCheck(path) {
    if (runButton.disabled) return;
    runButton.disabled = true;
    selfButton.disabled = true;
    statusEl.textContent = '';
    verdictCard.hidden = true;
    toolbar.hidden = true;
    groupsEl.replaceChildren();
    resetProgress();
    try {
      const response = await fetch('/api/check/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path, full: fullRepo.checked }),
      });
      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => ({}));
        statusEl.textContent = payload.message || ('体检失败（HTTP ' + response.status + '）');
        progressBox.hidden = true;
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let gotResult = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n');
        while (index !== -1) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          index = buffer.indexOf('\n');
          if (line === '') continue;
          let message;
          try { message = JSON.parse(line); } catch { continue; }
          if (message.type === 'progress') markStep(message.id);
          if (message.type === 'result') {
            gotResult = true;
            saveHistory(path);
            render(message.result);
          }
          if (message.type === 'error') statusEl.textContent = message.message;
        }
      }
      if (!gotResult && statusEl.textContent === '') statusEl.textContent = '体检没有返回结果。';
      finishProgress();
    } catch (error) {
      statusEl.textContent = '请求失败：' + error.message;
      progressBox.hidden = true;
    } finally {
      runButton.disabled = false;
      selfButton.disabled = false;
    }
  }

  function exportReport() {
    if (!currentResult) return;
    const lines = [
      '# 插件交付体检报告',
      '',
      `- 目录：${currentResult.targetDir}`,
      `- 仓内路径：${currentResult.pluginRel || '（不在仓库内）'}`,
      `- 版本：${currentResult.currentVersion || '未知'}`,
      `- 结论：${currentResult.verdict}`,
      `- 分数：${scoreOf(currentResult)}/100（红 ${currentResult.counts.red} · 黄 ${currentResult.counts.yellow} · 信息 ${currentResult.counts.info}）`,
      '',
      '注：本报告只覆盖机械检查项，不代表可以合入或上架；上架以官方市场审核为准。',
      '',
    ];
    const sorted = [...currentResult.findings].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    for (const item of sorted) {
      lines.push(`## [${LEVEL_NAME[item.level] ?? item.level}] ${item.title}`);
      lines.push('', item.detail, '');
      if (item.why) lines.push(`为什么：${item.why}`, '');
      if (item.evidence?.length) lines.push('证据：', '', '```', ...item.evidence, '```', '');
      if (item.fix) lines.push(`修复：${item.fix}`, '');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'ship-check-report.md';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- events ----------
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const path = input.value.trim();
    if (!path) {
      statusEl.textContent = '请先填插件目录路径。';
      input.focus();
      return;
    }
    void runCheck(path);
  });

  selfButton.addEventListener('click', async () => {
    if (runButton.disabled) return;
    selfButton.disabled = true;
    try {
      const response = await fetch('/api/self');
      const payload = await response.json();
      if (response.ok && payload.pluginDir) {
        input.value = payload.pluginDir;
        void runCheck(payload.pluginDir);
      } else {
        statusEl.textContent = '拿不到本插件目录，请手动填写路径。';
        selfButton.disabled = false;
      }
    } catch (error) {
      statusEl.textContent = '拿不到本插件目录：' + error.message;
      selfButton.disabled = false;
    }
  });

  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      activeFilter = chip.dataset.filter;
      applyFilters();
    });
  }
  searchInput.addEventListener('input', applyFilters);
  onlyBlocking.addEventListener('change', applyFilters);
  expandAll.addEventListener('click', () => {
    allExpanded = !allExpanded;
    for (const box of groupsEl.querySelectorAll('.evidence-box')) box.open = allExpanded;
    expandAll.textContent = allExpanded ? '全部收起' : '全部展开';
  });
  exportButton.addEventListener('click', exportReport);

  $('help-toggle').addEventListener('click', () => { helpModal.hidden = false; });
  $('help-close').addEventListener('click', () => { helpModal.hidden = true; });
  helpModal.addEventListener('click', (event) => {
    if (event.target === helpModal) helpModal.hidden = true;
  });

  document.addEventListener('keydown', (event) => {
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (event.key === 'Escape') {
      helpModal.hidden = true;
      if (typing) event.target.blur();
      return;
    }
    if (typing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '/') { event.preventDefault(); searchInput.focus(); return; }
    if (event.key === 'Enter') { event.preventDefault(); form.requestSubmit(); return; }
    const map = { 1: 'red', 2: 'yellow', 3: 'info', 0: 'all' };
    if (map[event.key]) { activeFilter = map[event.key]; applyFilters(); return; }
    if (event.key === 'e' || event.key === 'E') exportReport();
    if (event.key === 't' || event.key === 'T') $('theme-toggle').click();
  });

  renderHistory();

  const params = new URLSearchParams(location.search);
  const preset = params.get('path');
  if (preset) {
    input.value = preset;
    if (params.get('run') === '1') void runCheck(preset);
  }
})();
