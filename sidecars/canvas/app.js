(() => {
  const POLL_ACTIVE_MS = 350;
  const POLL_IDLE_MS = 750;
  const POLL_HIDDEN_MS = 3000;
  const MAX_PENDING_QUEUE = 10;
  const CLIENT_STALE_FALLBACK_MS = 20000;
  const TARGET_ROW_H = 32;

  const PACE = {
    slideMs: 980,
    sameFileSlideMs: 680,
    stageGapMs: 1450,
    sameFileGapMs: 1000,
    newFileGapMs: 240,
    delCharMs: 30,
    genCharMs: 46,
    maxDelLineMs: 1450,
    maxGenLineMs: 2150,
    panReturnHoldMs: 420,
    turnBeatMs: 240,
    nextMs: 700,
  };

  const GRAPHEME_SEG = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

  function splitGraphemes(str) {
    if (!str) return [];
    if (GRAPHEME_SEG) return Array.from(GRAPHEME_SEG.segment(str), (s) => s.segment);
    return Array.from(str);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const CODE_LANGS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'py', 'go', 'rs', 'java', 'cs', 'c', 'cpp', 'sh', 'yaml', 'yml',
    'html', 'css',
  ]);
  const KW_SET = new Set([
    'export', 'import', 'from', 'interface', 'type', 'class', 'private', 'readonly', 'public', 'protected',
    'const', 'let', 'var', 'async', 'function', 'def', 'await', 'if', 'else', 'elif', 'for', 'while', 'do',
    'switch', 'case', 'break', 'continue', 'return', 'throw', 'raise', 'new', 'null', 'None', 'undefined',
    'true', 'True', 'false', 'False', 'try', 'catch', 'except', 'finally', 'void', 'struct', 'fn', 'pub', 'use',
    'extends', 'implements', 'typeof', 'instanceof', 'in', 'of', 'as', 'default', 'static', 'yield', 'with',
    'lambda', 'pass', 'and', 'or', 'not', 'is', 'self', 'this', 'super',
  ]);
  const TYPE_SET = new Set([
    'Promise', 'string', 'number', 'boolean', 'any', 'unknown', 'never', 'Error', 'Map', 'Set', 'Date',
    'Math', 'JSON', 'Array', 'Object', 'RegExp', 'Record', 'Partial', 'Required', 'Readonly', 'console',
    'process', 'fs', 'path', 'URL', 'Response', 'Request',
  ]);

  function highlightHtml(line) {
    const re = /(<!--.*?-->|<!--.*$|<\/?[A-Za-z][A-Za-z0-9:-]*|\/?>|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\b[A-Za-z_:][A-Za-z0-9_.:-]*(?=\s*=))/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('<!--')) out += `<span class="tok-comment">${esc}</span>`;
      else if (tok[0] === '<' || tok === '>' || tok === '/>') out += `<span class="tok-tag">${esc}</span>`;
      else if (tok[0] === '"' || tok[0] === "'") out += `<span class="tok-string">${esc}</span>`;
      else out += `<span class="tok-attr">${esc}</span>`;
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  function highlightCss(line) {
    const re = /(\/\*.*?\*\/|\/\*.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|#[0-9A-Fa-f]{3,8}\b|--[A-Za-z0-9_-]+|\b-?\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b|[.#@][A-Za-z_-][A-Za-z0-9_-]*|[A-Za-z-]+(?=\s*:))/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('/*')) out += `<span class="tok-comment">${esc}</span>`;
      else if (tok[0] === '"' || tok[0] === "'") out += `<span class="tok-string">${esc}</span>`;
      else if (tok[0] === '#' && /^#[0-9A-Fa-f]{3,8}$/.test(tok)) out += `<span class="tok-color">${esc}</span>`;
      else if (tok.startsWith('--')) out += `<span class="tok-attr">${esc}</span>`;
      else if (tok[0] === '.' || tok[0] === '#' || tok[0] === '@') out += `<span class="tok-tag">${esc}</span>`;
      else if (/^-?\d/.test(tok)) out += `<span class="tok-number">${esc}</span>`;
      else out += `<span class="tok-prop">${esc}</span>`;
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  // Single-pass tokenizer over raw text so regexes never touch generated HTML
  function highlightCode(line, lang) {
    if (!line) return '&nbsp;';
    if (!CODE_LANGS.has(lang)) return escapeHtml(line);
    if (lang === 'html') return highlightHtml(line);
    if (lang === 'css') return highlightCss(line);

    const allowHashComment = lang === 'py' || lang === 'sh' || lang === 'yaml' || lang === 'yml';
    const re = allowHashComment
      ? /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)|\b\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g
      : /(\/\/.*$|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)|\b\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out += escapeHtml(line.slice(last, m.index));
      const tok = m[0];
      const esc = escapeHtml(tok);
      if (tok.startsWith('//') || (allowHashComment && tok.startsWith('#'))) {
        out += `<span class="tok-comment">${esc}</span>`;
      } else if (tok[0] === '"' || tok[0] === "'" || tok[0] === '`') {
        out += `<span class="tok-string">${esc}</span>`;
      } else if (tok[0] >= '0' && tok[0] <= '9') {
        out += `<span class="tok-number">${esc}</span>`;
      } else if (KW_SET.has(tok)) {
        out += `<span class="tok-kw">${esc}</span>`;
      } else if (TYPE_SET.has(tok)) {
        out += `<span class="tok-type">${esc}</span>`;
      } else {
        out += esc;
      }
      last = re.lastIndex;
    }
    if (last < line.length) out += escapeHtml(line.slice(last));
    return out || '&nbsp;';
  }

  function renderInlineMd(text) {
    let s = escapeHtml(text);
    s = s.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  function formatRowInner(text, kind, lang, caretCls, visualDedent = 0) {
    const caret = caretCls ? `<span class="typing-caret ${caretCls}"></span>` : '';
    if (kind === 'doc') {
      const trimmed = text.trimStart();
      if (!text.length) return caret || '&nbsp;';
      if (trimmed.startsWith('```')) {
        return `<span class="md-fence">${escapeHtml(text)}</span>${caret}`;
      }
      const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
      if (hMatch) {
        return `<span style="font-weight:600;color:var(--lc-fg)">${renderInlineMd(hMatch[2])}</span>${caret}`;
      }
      if (trimmed.startsWith('> ')) {
        return `<span class="md-quote-bar">▎</span><span style="color:var(--lc-muted)">${renderInlineMd(trimmed.slice(2))}</span>${caret}`;
      }
      const chkMatch = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.*)$/);
      if (chkMatch) {
        const done = chkMatch[1].toLowerCase() === 'x';
        const icon = done
          ? '<span class="md-check-done">✓</span>'
          : '<span class="md-check-todo">○</span>';
        return `${icon}<span>${renderInlineMd(chkMatch[2])}</span>${caret}`;
      }
      if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
        return `<span style="color:var(--lc-muted);margin-right:6px">•</span><span>${renderInlineMd(trimmed.slice(2))}</span>${caret}`;
      }
      if (trimmed.startsWith('|') && trimmed.includes('|')) {
        const parts = text.split('|').map((seg) => renderInlineMd(seg.trim()));
        const html = parts.join('<span class="md-pipe">│</span>');
        return `<span>${html}</span>${caret}`;
      }
      return `<span>${renderInlineMd(text)}</span>${caret}`;
    }

    // Visual-only shared indent folding for narrow panes (never mutates source text truth)
    let displayLine = text;
    let dedentBadge = '';
    if (visualDedent > 0 && text.length > 0) {
      let lead = 0;
      while (lead < text.length && text[lead] === ' ') lead++;
      if (lead >= visualDedent) {
        displayLine = text.slice(visualDedent);
        dedentBadge = '<span class="dedent-guide">›</span>';
      }
    }
    const rendered = displayLine.length ? highlightCode(displayLine, lang) : '';
    return dedentBadge + rendered + caret || '&nbsp;';
  }

  // O(N log N) Prefix/Suffix Trim + Patience Unique-Line Anchor Diff
  function fastDiffLines(a, b) {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (
      suf < a.length - pre &&
      suf < b.length - pre &&
      a[a.length - 1 - suf] === b[b.length - 1 - suf]
    ) suf++;

    const ops = [];
    for (let i = 0; i < pre; i++) {
      ops.push({ type: 'eq', oldNo: i + 1, newNo: i + 1, text: a[i] });
    }

    function diffRange(arrA, offA, arrB, offB) {
      let lp = 0;
      while (lp < arrA.length && lp < arrB.length && arrA[lp] === arrB[lp]) lp++;
      let ls = 0;
      while (
        ls < arrA.length - lp &&
        ls < arrB.length - lp &&
        arrA[arrA.length - 1 - ls] === arrB[arrB.length - 1 - ls]
      ) ls++;

      for (let i = 0; i < lp; i++) {
        ops.push({ type: 'eq', oldNo: offA + i + 1, newNo: offB + i + 1, text: arrA[i] });
      }

      const subA = arrA.slice(lp, arrA.length - ls);
      const subB = arrB.slice(lp, arrB.length - ls);
      const subOffA = offA + lp;
      const subOffB = offB + lp;

      if (subA.length === 0) {
        for (let j = 0; j < subB.length; j++) ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
      } else if (subB.length === 0) {
        for (let i = 0; i < subA.length; i++) ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
      } else if (subA.length * subB.length <= 40000) {
        const m = subA.length;
        const n = subB.length;
        const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
        for (let i = m - 1; i >= 0; i--) {
          for (let j = n - 1; j >= 0; j--) {
            dp[i][j] = subA[i] === subB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
          }
        }
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
          if (subA[i] === subB[j]) {
            ops.push({ type: 'eq', oldNo: subOffA + i + 1, newNo: subOffB + j + 1, text: subA[i] });
            i++;
            j++;
          } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
            i++;
          } else {
            ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
            j++;
          }
        }
        while (i < m) { ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] }); i++; }
        while (j < n) { ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] }); j++; }
      } else {
        for (let i = 0; i < subA.length; i++) ops.push({ type: 'del', oldNo: subOffA + i + 1, newNo: null, text: subA[i] });
        for (let j = 0; j < subB.length; j++) ops.push({ type: 'add', oldNo: null, newNo: subOffB + j + 1, text: subB[j] });
      }

      for (let i = 0; i < ls; i++) {
        const iA = arrA.length - ls + i;
        const iB = arrB.length - ls + i;
        ops.push({ type: 'eq', oldNo: offA + iA + 1, newNo: offB + iB + 1, text: arrA[iA] });
      }
    }

    diffRange(a.slice(pre, a.length - suf), pre, b.slice(pre, b.length - suf), pre);

    for (let i = 0; i < suf; i++) {
      const iA = a.length - suf + i;
      const iB = b.length - suf + i;
      ops.push({ type: 'eq', oldNo: iA + 1, newNo: iB + 1, text: a[iA] });
    }
    return ops;
  }

  function smartCommonPrefixGraphemes(oldG, newG) {
    let i = 0;
    const minLen = Math.min(oldG.length, newG.length);
    while (i < minLen && oldG[i] === newG[i]) i++;
    const nonSpace = oldG.slice(0, i).join('').trim().length;
    if (nonSpace >= 2) return i;
    let spA = 0;
    let spB = 0;
    while (spA < oldG.length && oldG[spA] === ' ') spA++;
    while (spB < newG.length && newG[spB] === ' ') spB++;
    return Math.min(spA, spB);
  }

  function planChangeBlockSteps(dels, adds) {
    const D = dels.length;
    const A = adds.length;
    const score = (di, aj) => {
      const og = splitGraphemes(dels[di].op.text);
      const ng = splitGraphemes(adds[aj].op.text);
      const p = smartCommonPrefixGraphemes(og, ng);
      const ns = og.slice(0, p).join('').trim().length;
      return ns >= 3 ? p + 10 : 1;
    };
    const dp = Array.from({ length: D + 1 }, () => new Int32Array(A + 1));
    const choice = Array.from({ length: D + 1 }, () => new Uint8Array(A + 1));

    for (let i = D - 1; i >= 0; i--) {
      for (let j = A - 1; j >= 0; j--) {
        const pv = score(i, j) + dp[i + 1][j + 1];
        const sd = dp[i + 1][j];
        const sa = dp[i][j + 1];
        if (pv >= sd && pv >= sa) { dp[i][j] = pv; choice[i][j] = 1; }
        else if (sd >= sa) { dp[i][j] = sd; choice[i][j] = 2; }
        else { dp[i][j] = sa; choice[i][j] = 3; }
      }
    }

    const steps = [];
    let i = 0;
    let j = 0;
    while (i < D && j < A) {
      if (choice[i][j] === 1) { steps.push({ kind: 'rewrite', delItem: dels[i], addItem: adds[j] }); i++; j++; }
      else if (choice[i][j] === 2) { steps.push({ kind: 'delete', delItem: dels[i] }); i++; }
      else { steps.push({ kind: 'insert', addItem: adds[j], beforeDel: dels[i] }); j++; }
    }
    while (i < D) steps.push({ kind: 'delete', delItem: dels[i++] });
    while (j < A) steps.push({ kind: 'insert', addItem: adds[j++], beforeDel: null });
    return steps;
  }

  // ---------- DOM ----------
  const viewport = document.getElementById('apertureViewport');
  const track = document.getElementById('apertureTrack');
  const floatingFile = document.getElementById('floatingFile');
  const floatingDot = document.getElementById('floatingDot');
  const floatingName = document.getElementById('floatingName');
  const extControls = document.getElementById('extControls');
  const extStageRoot = document.getElementById('extStageRoot');
  const themeToggle = document.getElementById('themeToggle');

  // ---------- Day / Night Theme Toggle ----------
  const THEME_STORAGE_KEY = 'live-canvas-theme';
  const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

  function detectHostTheme() {
    if (document.documentElement.classList.contains('light')) return 'light';
    if (document.documentElement.classList.contains('dark')) return 'dark';
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--lc-bg').trim()
      || getComputedStyle(document.body).backgroundColor;
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (m) {
      const luma = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      return luma >= 140 ? 'light' : 'dark';
    }
    if (bg.startsWith('#') && bg.length >= 7) {
      const r = parseInt(bg.slice(1, 3), 16);
      const g = parseInt(bg.slice(3, 5), 16);
      const b = parseInt(bg.slice(5, 7), 16);
      return (0.299 * r + 0.587 * g + 0.114 * b) >= 140 ? 'light' : 'dark';
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  let activeTheme = null;
  function applyCanvasTheme(theme, persist = false) {
    const next = theme === 'light' ? 'light' : 'dark';
    activeTheme = next;
    document.documentElement.setAttribute('data-lc-theme', next);
    if (themeToggle) {
      themeToggle.innerHTML = next === 'dark' ? ICON_SUN : ICON_MOON;
      const label = next === 'dark' ? '切换为白天模式' : '切换为黑夜模式';
      themeToggle.title = label;
      themeToggle.setAttribute('aria-label', label);
    }
    if (persist) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore sandboxed storage errors
      }
    }
    if (extHost) extHost.emit('theme:change', { theme: next });
  }

  function initCanvasTheme() {
    let saved = null;
    try {
      const v = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (v === 'light' || v === 'dark') saved = v;
    } catch {
      saved = null;
    }
    applyCanvasTheme(saved || detectHostTheme(), false);
    if (themeToggle) {
      themeToggle.addEventListener('click', () => {
        applyCanvasTheme(activeTheme === 'dark' ? 'light' : 'dark', true);
      });
    }
  }
  let extHost = null;
  initCanvasTheme();

  // ---------- Generic Plugin-of-a-Plugin Extension Host (Zero Pet/FX Coupling) ----------
  function createExtensionHost() {
    const listeners = new Map();
    const mounted = new Map();
    const sharedStore = new Map();

    function on(event, handler) {
      if (typeof handler !== 'function') return () => {};
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => {
        const set = listeners.get(event);
        if (set) set.delete(handler);
      };
    }

    function off(event, handler) {
      const set = listeners.get(event);
      if (set) set.delete(handler);
    }

    function emit(event, payload) {
      const set = listeners.get(event);
      if (!set || set.size === 0) return [];
      const results = [];
      for (const fn of [...set]) {
        try {
          results.push(fn(payload));
        } catch {
          // Fault-isolate sub-plugins so parent stage never breaks
        }
      }
      return results;
    }

    function emitAnticipation(event, payload) {
      const results = emit(event, payload);
      let maxMs = 0;
      for (const r of results) {
        if (typeof r === 'number' && Number.isFinite(r) && r > maxMs) {
          maxMs = r;
        }
      }
      return Math.min(260, Math.max(0, Math.round(maxMs)));
    }

    function measureSlot(slot) {
      if (!slot || !slot.el) return null;
      const vr = viewport.getBoundingClientRect();
      if (!vr.width || !vr.height) return null;
      const sr = slot.el.getBoundingClientRect();
      const tr = slot.textEl ? slot.textEl.getBoundingClientRect() : sr;
      const rowTop = sr.top - vr.top;
      const rowY = rowTop + sr.height * 0.5;
      const caret = slot.innerSpan ? slot.innerSpan.querySelector('.typing-caret') : null;
      let x;
      let y = rowY;
      if (caret) {
        const cr = caret.getBoundingClientRect();
        x = cr.left - vr.left + cr.width * 0.5;
        y = cr.top - vr.top + cr.height * 0.5;
      } else if (slot.innerSpan) {
        const ir = slot.innerSpan.getBoundingClientRect();
        x = Math.min(tr.right - vr.left - 14, Math.max(tr.left - vr.left + 6, ir.right - vr.left));
      } else {
        x = tr.left - vr.left + 12;
      }
      return {
        x: Math.max(52, Math.min(vr.width - 10, x)),
        y: Math.max(10, Math.min(vr.height - 10, y)),
        rowTop,
        rowHeight: sr.height || state.exactRowH,
        rowY: Math.max(10, Math.min(vr.height - 10, rowY)),
        rowLeft: Math.max(50, tr.left - vr.left),
        rowRight: Math.min(vr.width - 10, tr.right - vr.left),
        hasCaret: Boolean(caret),
        text: typeof slot.text === 'string' ? slot.text : '',
      };
    }

    function getAssetUrl(extId, relFile) {
      const qs = new URLSearchParams({ id: extId, file: relFile });
      const tok = pageParams.get('token');
      if (tok) qs.set('token', tok);
      return `/api/ext-asset?${qs.toString()}`;
    }

    function loadStyle(href) {
      return new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        link.onload = () => resolve(true);
        link.onerror = () => resolve(false);
        document.head.appendChild(link);
      });
    }

    function loadScript(src) {
      return new Promise((resolve) => {
        const sc = document.createElement('script');
        sc.src = src;
        sc.async = false;
        sc.onload = () => resolve(true);
        sc.onerror = () => resolve(false);
        document.head.appendChild(sc);
      });
    }

    const publicApi = {
      version: '1.0.0',
      on,
      off,
      getTheme: () => activeTheme || 'dark',
      getViewport: () => ({
        el: viewport,
        width: viewport.clientWidth || 420,
        height: viewport.clientHeight || 560,
        rowHeight: state.exactRowH,
      }),
      getOverlayRoot: () => extStageRoot,
      getControlsRoot: () => extControls,
      measureSlot,
      getAssetUrl,
      getStore: (k) => sharedStore.get(k),
      setStore: (k, v) => { sharedStore.set(k, v); return v; },
      registerExtension(ext) {
        if (!ext || typeof ext.id !== 'string' || typeof ext.mount !== 'function') return false;
        if (mounted.has(ext.id)) {
          try { mounted.get(ext.id)?.unmount?.(); } catch {}
          mounted.delete(ext.id);
        }
        try {
          const cleanup = ext.mount(publicApi);
          mounted.set(ext.id, {
            id: ext.id,
            unmount: typeof cleanup === 'function' ? cleanup : (typeof ext.unmount === 'function' ? ext.unmount : null),
          });
          return true;
        } catch (err) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[LiveCanvas] extension mount failed:', ext.id, err);
          }
          return false;
        }
      },
    };

    let loadedOnce = false;
    let loadingPromise = null;

    async function loadDiscoveredExtensions() {
      if (loadedOnce) return true;
      if (loadingPromise) return loadingPromise;
      loadingPromise = (async () => {
        try {
          const data = await fetchJson('/api/extensions');
          const list = Array.isArray(data?.extensions) ? data.extensions : [];
          for (const ext of list) {
            const v = encodeURIComponent(ext.version || '1');
            for (const cssFile of ext.styles || []) {
              await loadStyle(`${getAssetUrl(ext.id, cssFile)}&v=${v}`);
            }
            for (const jsFile of ext.scripts || []) {
              await loadScript(`${getAssetUrl(ext.id, jsFile)}&v=${v}`);
            }
          }
          loadedOnce = true;
          return true;
        } catch (err) {
          // Older sidecar process without /api/extensions -> stay clean pure host and retry on next focus
          if (typeof console !== 'undefined' && console.info) {
            console.info('[LiveCanvas] /api/extensions unavailable (sidecar restart needed for sub-plugins):', err?.message || err);
          }
          return false;
        } finally {
          loadingPromise = null;
        }
      })();
      return loadingPromise;
    }

    window.LiveCanvasHost = publicApi;
    return { emit, emitAnticipation, loadDiscoveredExtensions, api: publicApi };
  }
  extHost = createExtensionHost();

  // ---------- Host Conversation Context ----------
  const pageParams = new URLSearchParams(window.location.search);
  const currentConv = () => window.sidecar?.conversationId || pageParams.get('conversationId') || '';

  function belongsToConv(scene, conv) {
    if (!conv) return true;
    return scene.conversationId === conv || scene.rootConversationId === conv;
  }

  async function fetchJson(url) {
    if (window.sidecar?.fetch) {
      try {
        const r = await window.sidecar.fetch(url, { method: 'GET', cache: 'no-store' });
        if (r.ok) return await r.json();
      } catch {
        // Fall through to standard fetch on transient bridge issues
      }
    }
    const r = await window.fetch(url, { method: 'GET', cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  }

  // ---------- State ----------
  const state = {
    windowSize: 18,
    exactRowH: TARGET_ROW_H,
    convId: currentConv(),
    lastSeq: 0,
    initialized: false,
    queue: [],
    processing: false,
    polling: false,
    currentFile: '',
    currentKind: 'code',
    currentLang: 'ts',
    currentBaseOffset: 0,
    currentLines: [],
    visualDedent: 0,
    standbyCompact: false,
    winStart: 0,
    topPad: 18,
    slots: [],
    timers: [],
    runGen: 0,
    agentActive: false,
    agentStatus: 'idle',
    activity: null,
    lastActivityId: '',
    playingSceneType: '',
    lastScene: null,
    snappedSeq: 0,
  };

  function sleep(ms, gen) {
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        state.timers = state.timers.filter((t) => t !== id);
        resolve(gen === state.runGen);
      }, ms);
      state.timers.push(id);
    });
  }

  function setAccentDot(mode) {
    const colorMap = {
      idle: 'var(--lc-muted)',
      orig: 'var(--lc-info)',
      wait: 'var(--lc-warning)',
      del:  'var(--lc-error)',
      gen:  'var(--lc-success)',
      done: 'var(--lc-success)',
      thinking: 'var(--lc-gem-violet)',
      reading: 'var(--lc-info)',
      searching: 'var(--lc-info)',
      running: 'var(--lc-warning)',
      delegating: 'var(--lc-gem-pink)',
      browsing: 'var(--lc-gem-blue)',
      mcp: 'var(--lc-primary)',
      error: 'var(--lc-error)',
    };
    floatingDot.style.background = colorMap[mode] || colorMap.idle;
    floatingDot.classList.toggle('is-active', mode !== 'idle' && mode !== 'done');
  }

  function refreshFloatingBadge() {
    if (state.agentActive && state.activity && state.activity.label && (!state.processing || state.playingSceneType === 'inspect')) {
      floatingName.textContent = state.activity.label;
      floatingFile.classList.remove('hidden');
      const dotMode = state.activity.stage === 'error' ? 'error' : (state.activity.phase || 'thinking');
      setAccentDot(dotMode);
      return;
    }
    if (state.currentFile) {
      floatingName.textContent = state.currentFile.split('/').pop();
      floatingFile.classList.remove('hidden');
    } else {
      floatingFile.classList.add('hidden');
    }
  }

  function syncAgentActivity(active, activity) {
    const cleanAct = active && activity && typeof activity === 'object' ? activity : null;
    const nextId = cleanAct ? String(cleanAct.id || `${cleanAct.phase}:${cleanAct.label}:${cleanAct.timestamp || 0}`) : '';
    const changed = nextId !== state.lastActivityId || Boolean(cleanAct) !== Boolean(state.activity);
    state.activity = cleanAct;
    state.lastActivityId = nextId;
    refreshFloatingBadge();
    if (changed) {
      extHost.emit('agent:activity', { active: Boolean(active), activity: cleanAct });
    }
  }

  function syncViewportDimensions() {
    const h = viewport.clientHeight;
    if (!h || h < 80) return false;
    const nextN = Math.max(6, Math.round(h / TARGET_ROW_H));
    const nextRowH = h / nextN;
    const changedN = nextN !== state.windowSize;
    state.windowSize = nextN;
    state.exactRowH = nextRowH;
    document.documentElement.style.setProperty('--row-h', `${nextRowH.toFixed(3)}px`);
    return changedN;
  }

  // Seamless distance-fading Gemini micro-starfield texture for short-file top padding (never steals focus)
  function formatPureTexture(distFromBoundary) {
    if (distFromBoundary === 0) {
      return '────────────────────────────────────────────────────────────';
    }
    const textures = [
      '·    ∘    ·         ·    ∘    ·         ·    ∘    ·',
      '   ·         ·   ✧    ·         ·    ∘    ·         ·',
      '·         ∘    ·         ·    ·         ∘    ·',
      '     ∘    ·         ·         ·    ✧    ·         ·',
    ];
    return textures[(distFromBoundary - 1) % textures.length];
  }

  // High-resolution Unicode Braille Gemini Star-Cat Symbol Art (2 tight sub-rows per 32px slot = seamless dot-matrix!)
  // Color tags: c=cat silhouette, r=Gemini starlight rim-light, b=blue, v=violet, p=pink, g=gold
  const GEMINI_CAT_BRAILLE_FULL = {
    lines: [
      '⠀⣀⡀⠀⠀⠀⠀⠀⠀⢀⣤⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡀⠀⠀⠀⡄⠀⠀',
      '⢰⣿⣿⣆⠀⠀⠀⠀⢠⣿⣿⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢰⡇⠀⠀⠙⠟⠁⠀',
      '⢸⣿⣿⣿⣧⣤⣤⣴⣿⣿⣿⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣿⣿⣄⠀⠀⠀⠀⠀',
      '⢸⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡀⠀⠀⠀⠀⠀⠀⠰⠶⣿⣿⣿⣿⣿⣿⠶⠆⠀⠀',
      '⠈⣿⣿⣿⣿⠁⣨⠙⣿⣿⠡⢱⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⣿⣿⠋⠀⠀⠀⠀⠀',
      '⠀⣿⣿⣿⣿⠷⠤⢶⣿⣿⣷⣿⣖⡒⠒⠢⠀⠀⠀⠀⠀⠀⠸⡏⠀⠀⣠⣧⣀⠀',
      '⠀⢻⣿⣥⡴⢒⣡⣼⣿⣿⣿⡟⠀⠈⠑⠂⠀⠀⠀⠀⠀⠀⠀⠁⠀⠀⠙⠟⠁⠀',
      '⠀⠈⣿⣯⣴⣿⣿⣿⣿⣿⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⠀⢰⣿⣿⣿⣿⣿⣿⣿⣿⣦⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⠀⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣧⣄⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣶⣶⣤⡀',
      '⠀⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣦⡀⠀⠀⠀⠀⠀⠀⢀⣾⣿⡿⠿⠿⠿⠇',
      '⠀⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣆⠀⠀⠀⠀⠀⣾⣿⡟⠀⠀⠀⠀⠀',
      '⠀⠘⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣆⠀⠀⠀⠀⣿⣿⡇⠀⠀⠀⠀⠀',
      '⠀⠀⠹⣿⣿⣿⣿⣿⣿⣿⣿⢻⣿⣿⣿⣿⣿⣿⡀⠀⠀⠀⢻⣿⣧⠀⠀⠀⠀⠀',
      '⠀⠀⠀⢻⣿⣿⡟⣿⣿⣿⡟⢚⣥⣶⣿⣿⣿⣿⡇⠀⠀⠀⠈⢿⣿⡆⠀⠀⠀⠀',
      '⠀⠀⠀⠘⣿⣿⡇⣿⣿⣿⢣⣿⣿⣿⣿⣿⣿⣿⣷⠀⠀⠀⠀⢸⣿⣿⠀⠀⠀⠀',
      '⠀⠀⠀⠀⣿⣿⡇⣿⣿⡏⣾⣿⣿⣿⣿⣿⣿⣿⡿⠀⠀⠀⠀⢸⣿⣿⠀⠀⠀⠀',
      '⠀⠀⠀⠀⢸⣿⢳⣿⣿⢱⣿⣿⣿⣿⣿⣿⣿⣿⡇⠀⠀⢀⣠⣿⣿⠇⠀⠀⠀⠀',
      '⠀⠀⠀⣠⣾⢟⣼⣿⡟⡞⣩⣭⣿⣿⣿⣿⣿⣿⣷⣶⣾⣿⣿⡿⠋⠀⠀⠀⠀⠀',
      '⠀⠀⠀⠙⠛⠘⠿⠿⠃⠙⠛⠛⠛⠛⠛⠛⠛⠛⠛⠛⠛⠋⠁⠀⠀⠀⠀⠀⠀⠀',
    ],
    tags: [
      ' cc      cr            b   g  ',
      'cccc    ccr           bv  ggg ',
      'ccccccccccr          bvvv     ',
      'ccccccccccrr      bbvvvvpppp  ',
      'cccccccccccr         vvpp     ',
      ' cccccccccccccrr      pp  ppp ',
      ' ccccccccccc crr       p  ppp ',
      ' ccccccccrr                   ',
      ' ccccccccrr                   ',
      ' cccccccccrrrr          rrrrrr',
      ' ccccccccccccrrr      rccccccc',
      ' ccccccccccccccrr     ccc     ',
      ' cccccccccccccccrr    ccc     ',
      '  ccccccccccccccccc   ccc     ',
      '   cccccccccccccccc   cccc    ',
      '   cccccccccccccccc    ccc    ',
      '    ccccccccccccccc    ccc    ',
      '    ccccccccccccccc  ccccc    ',
      '   cccccccccccccccccccccc     ',
      '   cccccccccccccccccccc       ',
    ],
  };

  const GEMINI_CAT_BRAILLE_COMPACT = {
    lines: [
      '⢠⣄⠀⠀⠀⠀⢠⡆⠀⠀⠀⠀⠀⠀⠀⠀⡄⠀⢠⣄⠀',
      '⢸⣿⣷⣀⣀⣰⣿⡇⠀⠀⠀⠀⠀⠀⠀⣸⣧⡀⠀⠁⠀',
      '⢸⣿⣿⣿⢿⣿⣿⠧⠀⠀⠀⠀⠀⠲⢾⣿⣿⡿⠖⠂⠀',
      '⢸⣿⣿⣧⣐⣸⣿⣤⣆⠀⢀⠀⠀⠀⠀⠹⡟⠀⢀⡄⠀',
      '⠈⣿⣯⠕⣠⣽⣿⣿⠋⠀⠂⠀⠀⠀⠀⠀⠁⠀⠙⠏⠀',
      '⠀⣽⣷⣿⣿⣿⣿⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀',
      '⢀⣿⣿⣿⣿⣿⣿⣷⣄⠀⠀⠀⠀⠀⠀⠀⠀⣠⣤⣤⡀',
      '⢸⣿⣿⣿⣿⣿⣿⣿⣿⣿⣦⡀⠀⠀⠀⢀⣾⡿⠛⠛⠃',
      '⠀⢿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⡀⠀⠀⢸⣿⠀⠀⠀⠀',
      '⠀⠘⣿⣿⣿⣿⣿⣿⣿⢿⣿⣿⣧⠀⠀⠸⣿⡆⠀⠀⠀',
      '⠀⠀⢸⣿⡿⣿⣿⢇⣶⣿⣿⣿⣿⠀⠀⠀⢹⣿⠀⠀⠀',
      '⠀⠀⠈⣿⣧⣿⡟⣾⣿⣿⣿⣿⣿⠀⠀⠀⢸⣿⠀⠀⠀',
      '⠀⠀⠀⣿⢿⣿⣿⢿⣿⣿⣿⣿⣿⣀⣀⣴⣿⠏⠀⠀⠀',
      '⠀⠀⠺⠟⠿⠟⠑⠿⠿⠿⠿⠿⠿⠿⠿⠛⠁⠀⠀⠀⠀',
    ],
    tags: [
      'cc    rr        b gg ',
      'ccccccrr       vvv g ',
      'cccccccr     bvvvppp ',
      'cccccccrr r    vp pp ',
      'cccccccrr r     p pp ',
      ' cccccrr             ',
      'cccccccrr        rrrr',
      'cccccccccrrr   rccccc',
      ' ccccccccccrr  cc    ',
      ' cccccccccccc  ccc   ',
      '  ccccccccccc   cc   ',
      '  ccccccccccc   cc   ',
      '   ccccccccccccccc   ',
      '  ccccccccccccccc    ',
    ],
  };

  function shouldUseCompactStandby(N) {
    const vw = viewport.clientWidth || 440;
    return N < 12 || vw < 410;
  }

  // Group contiguous same-tag Braille cells; blank cells use hidden '⣿' so glyph advance width is 100% uniform on Windows Segoe UI Symbol
  function renderBrailleSubRowHtml(line, tagLine) {
    let out = '';
    let i = 0;
    const len = line.length;
    while (i < len) {
      const tag = tagLine[i] || ' ';
      let j = i + 1;
      while (j < len && (tagLine[j] || ' ') === tag) j++;
      if (tag === ' ') {
        out += `<i class="br-sp">${'⣿'.repeat(j - i)}</i>`;
      } else {
        out += `<span class="br-${tag}">${escapeHtml(line.slice(i, j))}</span>`;
      }
      i = j;
    }
    return `<span class="standby-braille-line">${out}</span>`;
  }

  function createStandbyArtSlot(art, pairIdx) {
    const el = document.createElement('div');
    el.className = 'slot-row is-filler is-standby-art';

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = '~';

    const r0 = pairIdx * 2;
    const r1 = r0 + 1;
    const textEl = document.createElement('span');
    textEl.className = 'slot-text';
    textEl.innerHTML =
      renderBrailleSubRowHtml(art.lines[r0], art.tags[r0]) +
      renderBrailleSubRowHtml(art.lines[r1], art.tags[r1]);

    el.appendChild(gutterEl);
    el.appendChild(textEl);

    return {
      el, gutterEl, textEl, lineNo: null, isFiller: true, isStandbyArt: true, fillerPos: 'top',
      setFillerMeta() {},
      setLineNo() {},
      setState() {},
    };
  }

  function createFillerSlot(pos, distFromBoundary) {
    const el = document.createElement('div');
    const isBoundary = distFromBoundary === 0;
    el.className = `slot-row is-filler ${isBoundary ? 'is-boundary' : ''}`;
    if (!isBoundary) {
      el.style.opacity = Math.max(0.08, 0.28 - distFromBoundary * 0.016).toFixed(2);
    }

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = isBoundary ? (pos === 'top' ? '╭' : '╰') : '~';

    const textEl = document.createElement('span');
    textEl.className = 'slot-text is-filler-text';
    textEl.textContent = formatPureTexture(distFromBoundary);

    el.appendChild(gutterEl);
    el.appendChild(textEl);

    return {
      el, gutterEl, textEl, lineNo: null, isFiller: true, fillerPos: pos,
      setFillerMeta(nextPos, nextDist) {
        this.fillerPos = nextPos;
        const b = nextDist === 0;
        el.classList.toggle('is-boundary', b);
        el.style.opacity = b ? '' : Math.max(0.08, 0.28 - nextDist * 0.016).toFixed(2);
        gutterEl.textContent = b ? (nextPos === 'top' ? '╭' : '╰') : '~';
        textEl.textContent = formatPureTexture(nextDist);
      },
      setLineNo() {}, setState() {},
    };
  }

  function computeVisualDedent(linesA, linesB, kind) {
    if (kind === 'doc') return 0;
    const vw = viewport.clientWidth || 420;
    if (vw >= 580) return 0; // Plenty of room on wide panes -> show full native indent
    let minIndent = Infinity;
    const scan = (arr) => {
      for (const l of arr || []) {
        if (!l || !l.trim().length) continue;
        let sp = 0;
        while (sp < l.length && l[sp] === ' ') sp++;
        if (sp < minIndent) minIndent = sp;
      }
    };
    scan(linesA);
    scan(linesB);
    if (!Number.isFinite(minIndent) || minIndent < 8) return 0;
    return minIndent - 2; // Preserve 2 spaces + exact relative indent inside slice
  }

  function calcCharDelay(baseMs, totalChars, ch, maxLineMs) {
    const scaled = totalChars > 0 ? Math.min(baseMs, Math.max(12, Math.round(maxLineMs / totalChars))) : baseMs;
    return ch === ' ' ? Math.max(7, Math.round(scaled * 0.42)) : scaled;
  }

  function createRealSlot(text, lineNo, kind, lang, isContext = false, zeroH = false) {
    const el = document.createElement('div');
    el.className = `slot-row ${isContext ? 'is-context' : ''}`;
    if (zeroH) {
      el.style.height = '0px';
      el.style.opacity = '0';
    }

    const gutterEl = document.createElement('span');
    gutterEl.className = 'slot-gutter';
    gutterEl.textContent = String(lineNo);

    const textEl = document.createElement('span');
    textEl.className = `slot-text ${kind === 'code' ? 'is-code' : ''}`;
    const innerSpan = document.createElement('span');
    innerSpan.className = 'slot-inner';
    textEl.appendChild(innerSpan);

    const slot = {
      el, gutterEl, textEl, innerSpan,
      lineNo, text, kind, lang, isFiller: false,
      lastOverflowPx: 0,
      setContent(str, caretCls = null, opts = null) {
        slot.text = str;
        innerSpan.innerHTML = formatRowInner(str, slot.kind, slot.lang, caretCls, state.visualDedent);
        if (caretCls) {
          innerSpan.classList.remove('is-returning');
          const overflow = innerSpan.scrollWidth - textEl.clientWidth + 24;
          slot.lastOverflowPx = overflow > 0 ? overflow : 0;
          innerSpan.style.transform = overflow > 0 ? `translateX(-${overflow}px)` : 'translateX(0px)';
        } else if (opts && opts.keepPan) {
          innerSpan.classList.remove('is-returning');
        } else {
          if (opts && opts.smoothReturn) {
            innerSpan.classList.add('is-returning');
          } else {
            innerSpan.classList.remove('is-returning');
          }
          slot.lastOverflowPx = 0;
          innerSpan.style.transform = 'translateX(0px)';
        }
      },
      setLineNo(n) {
        slot.lineNo = n;
        gutterEl.textContent = String(n);
      },
      setState(mode) {
        el.classList.remove('state-deleting', 'state-generating', 'state-regenerated', 'state-scanning', 'is-context');
        if (mode === 'deleting') el.classList.add('state-deleting');
        else if (mode === 'generating') el.classList.add('state-generating');
        else if (mode === 'regenerated') el.classList.add('state-regenerated');
        else if (mode === 'scanning') el.classList.add('state-scanning');
        else if (mode === 'context') el.classList.add('is-context');
      },
    };

    slot.setContent(text, null);
    el.appendChild(gutterEl);
    el.appendChild(textEl);
    return slot;
  }

  function buildBottomAnchoredSlots(lines, start, N, kind, lang, baseOffset, allowStandbyArt = false) {
    // True empty standby screen (0 real lines and no active file): center high-res Braille Gemini Star-Cat inside N fixed slots
    if (allowStandbyArt && (!lines || lines.length === 0)) {
      const compact = shouldUseCompactStandby(N);
      state.standbyCompact = compact;
      const art = compact ? GEMINI_CAT_BRAILLE_COMPACT : GEMINI_CAT_BRAILLE_FULL;
      const artSlotCount = Math.floor(art.lines.length / 2);
      const artStart = Math.max(0, Math.floor((N - artSlotCount) / 2));
      const out = [];
      for (let k = 0; k < N; k++) {
        const pairIdx = k - artStart;
        if (pairIdx >= 0 && pairIdx < artSlotCount) {
          out.push(createStandbyArtSlot(art, pairIdx));
        } else {
          const dist = Math.max(1, k < artStart ? (artStart - k) : (k - (artStart + artSlotCount) + 1));
          out.push(createFillerSlot('top', dist));
        }
      }
      return { slots: out, topPad: N };
    }

    const topPad = Math.max(0, N - lines.length);
    const out = [];
    for (let k = 0; k < N; k++) {
      if (k < topPad) {
        const dist = lines.length === 0 ? (topPad - k) : (topPad - 1 - k);
        out.push(createFillerSlot('top', dist));
      } else {
        const fileIdx = start + (k - topPad);
        if (fileIdx < lines.length) {
          out.push(createRealSlot(lines[fileIdx], baseOffset + fileIdx + 1, kind, lang, false));
        } else {
          out.push(createFillerSlot('bottom', fileIdx - lines.length));
        }
      }
    }
    return { slots: out, topPad };
  }

  function refreshLineNumbersAndFillers() {
    let leadingTop = 0;
    while (leadingTop < state.slots.length && state.slots[leadingTop].isFiller) {
      leadingTop++;
    }
    state.topPad = leadingTop;

    const hasReal = leadingTop < state.slots.length;
    const isStandbyScreen = !hasReal && state.slots.some((s) => s.isStandbyArt);
    let realOrdinal = 0;
    let bottomFillerDist = 0;

    if (!isStandbyScreen) {
      state.slots.forEach((s, i) => {
        if (i < leadingTop) {
          const dist = hasReal ? (leadingTop - 1 - i) : (leadingTop - i);
          s.setFillerMeta('top', dist);
        } else if (!s.isFiller) {
          s.setLineNo(state.currentBaseOffset + state.winStart + realOrdinal + 1);
          realOrdinal++;
        } else {
          s.setFillerMeta('bottom', bottomFillerDist++);
        }
      });
    }

    refreshFloatingBadge();
  }

  function reconcileApertureAtomic() {
    syncViewportDimensions();
    const N = state.windowSize;
    track.style.transition = 'none';
    track.style.transform = 'translateY(0px)';
    track.innerHTML = '';

    const maxStart = Math.max(0, state.currentLines.length - N);
    state.winStart = Math.max(0, Math.min(maxStart, state.winStart));

    const built = buildBottomAnchoredSlots(
      state.currentLines,
      state.winStart,
      N,
      state.currentKind,
      state.currentLang,
      state.currentBaseOffset,
      !state.currentFile
    );
    state.topPad = built.topPad;
    state.slots = built.slots;
    built.slots.forEach((s) => track.appendChild(s.el));
    refreshLineNumbersAndFillers();
  }

  function computeWindowStart(totalLines, focusIdx, N) {
    if (totalLines <= N) return 0;
    // Place focal line slightly below mid-screen (~54%) so Row 0 top-right controls never obscure active edits
    const ideal = focusIdx - Math.max(2, Math.floor(N * 0.52));
    return Math.max(0, Math.min(totalLines - N, ideal));
  }

  // Strict Upward Reverse-Waterfall Window Glide (Bottom -> Top)
  async function glideWindowTo(targetLines, targetStart, scene, gen, opts = null) {
    extHost.emit('window:glide', { isSameFile: Boolean(opts && opts.isSameFile), file: scene.file });
    syncViewportDimensions();
    const N = state.windowSize;
    const isSameFile = Boolean(opts && opts.isSameFile);
    const slideDur = isSameFile ? PACE.sameFileSlideMs : PACE.slideMs;

    const divRow = document.createElement('div');
    divRow.className = `file-divider-row ${isSameFile ? 'is-same-file' : ''}`;
    const lineAnchor = (scene.baseLineOffset || 0) + targetStart + 1;
    const divLabel = isSameFile ? `⋮ L${lineAnchor}` : scene.file;
    divRow.innerHTML = `<span>${escapeHtml(divLabel)}</span><span class="file-divider-rule"></span>`;
    track.appendChild(divRow);

    const built = buildBottomAnchoredSlots(
      targetLines,
      targetStart,
      N,
      scene.kind || 'code',
      scene.lang || 'ts',
      scene.baseLineOffset || 0
    );
    built.slots.forEach((s) => track.appendChild(s.el));

    const shiftRows = state.slots.length + 1;
    const shiftPx = shiftRows * state.exactRowH;

    track.style.transition = 'none';
    track.style.transform = 'translateY(0px)';
    void track.offsetHeight;

    track.style.transition = `transform ${slideDur}ms cubic-bezier(0.22, 0.85, 0.25, 1)`;
    track.style.transform = `translateY(-${shiftPx}px)`;

    if (!(await sleep(slideDur + 25, gen))) return false;

    track.style.transition = 'none';
    while (track.children.length > N) track.removeChild(track.firstChild);
    track.style.transform = 'translateY(0px)';
    void track.offsetHeight;

    state.slots = built.slots;
    state.topPad = built.topPad;
    state.currentFile = scene.file;
    state.currentKind = scene.kind || 'code';
    state.currentLang = scene.lang || 'ts';
    state.currentBaseOffset = scene.baseLineOffset || 0;
    state.currentLines = [...targetLines];
    state.winStart = targetStart;
    refreshLineNumbersAndFillers();
    return true;
  }

  async function ensureLineInWindow(targetFileIdx, scene, gen) {
    const N = state.windowSize;
    const visibleSlotIdx = state.topPad + (targetFileIdx - state.winStart);
    if (visibleSlotIdx >= state.topPad && visibleSlotIdx < N) return true;
    const nextStart = computeWindowStart(Math.max(state.currentLines.length, targetFileIdx + 1), targetFileIdx, N);
    return await glideWindowTo(state.currentLines, nextStart, scene, gen, { isSameFile: true });
  }

  async function insertUpwardAt(targetFileIdx, gen) {
    const N = state.windowSize;
    const rowH = state.exactRowH;
    const rawSlotIdx = state.topPad + (targetFileIdx - state.winStart);
    const clampedSlotIdx = Math.max(0, Math.min(N, rawSlotIdx));

    const newSlot = createRealSlot(
      '',
      state.currentBaseOffset + targetFileIdx + 1,
      state.currentKind,
      state.currentLang,
      false,
      true
    );

    const refEl = clampedSlotIdx < state.slots.length ? state.slots[clampedSlotIdx].el : null;
    track.insertBefore(newSlot.el, refEl);
    state.slots.splice(clampedSlotIdx, 0, newSlot);

    const filePos = Math.max(0, Math.min(state.currentLines.length, targetFileIdx));
    state.currentLines.splice(filePos, 0, '');

    const topSlot = state.slots[0];
    const bottomSlot = state.slots[state.slots.length - 1];
    const evictBottom = clampedSlotIdx === 0 || bottomSlot.isFiller;

    void track.offsetHeight;

    newSlot.el.style.height = `${rowH}px`;
    newSlot.el.style.opacity = '1';
    extHost.emit('line:insert', { slot: newSlot });
    if (evictBottom) {
      bottomSlot.el.style.height = '0px';
      bottomSlot.el.style.opacity = '0';
    } else {
      topSlot.el.style.marginTop = `-${rowH}px`;
      topSlot.el.style.opacity = '0';
    }

    if (!(await sleep(320, gen))) return null;

    newSlot.el.style.height = '';
    if (evictBottom) {
      bottomSlot.el.remove();
      state.slots.pop();
    } else {
      const topWasFiller = topSlot.isFiller;
      topSlot.el.remove();
      state.slots.shift();
      if (topWasFiller) state.topPad = Math.max(0, state.topPad - 1);
      else state.winStart += 1;
    }

    refreshLineNumbersAndFillers();
    return newSlot;
  }

  async function deleteUpwardAt(delSlotIdx, gen) {
    const N = state.windowSize;
    const delSlot = state.slots[delSlotIdx];
    if (!delSlot || delSlot.isFiller) return true;

    const filePos = state.winStart + (delSlotIdx - state.topPad);
    if (filePos >= 0 && filePos < state.currentLines.length) {
      state.currentLines.splice(filePos, 1);
    }

    const incomingFileIdx = state.winStart + (N - 1 - state.topPad);
    let incomingSlot;
    if (incomingFileIdx < state.currentLines.length) {
      incomingSlot = createRealSlot(
        state.currentLines[incomingFileIdx],
        state.currentBaseOffset + incomingFileIdx + 1,
        state.currentKind,
        state.currentLang,
        true
      );
    } else {
      const existingBottomFillers = state.slots.slice(state.topPad).filter((s) => s.isFiller).length;
      incomingSlot = createFillerSlot('bottom', existingBottomFillers);
    }
    track.appendChild(incomingSlot.el);
    state.slots.push(incomingSlot);

    void track.offsetHeight;

    extHost.emit('line:collapse', { slot: delSlot });
    delSlot.el.style.height = '0px';
    delSlot.el.style.opacity = '0';

    if (!(await sleep(320, gen))) return false;

    delSlot.el.remove();
    state.slots.splice(delSlotIdx, 1);

    refreshLineNumbersAndFillers();
    return true;
  }

  async function animateBackspace(slot, fromStr, prefixGraphemes, gen) {
    const g = splitGraphemes(fromStr);
    const delCount = Math.max(0, g.length - prefixGraphemes);
    slot.setState('deleting');
    slot.setContent(fromStr, 'caret-del');
    if (delCount === 0) return true;
    const waitMs = extHost.emitAnticipation('edit:seek', { slot, mode: 'del', text: fromStr });
    if (waitMs > 0) {
      if (!(await sleep(waitMs, gen))) return false;
    }
    extHost.emit('edit:char', { slot, mode: 'del', index: 0, total: delCount, ch: '', text: fromStr });
    if (!(await sleep(120, gen))) return false;

    for (let len = g.length - 1; len >= prefixGraphemes; len--) {
      slot.setContent(g.slice(0, len).join(''), 'caret-del');
      extHost.emit('edit:char', { slot, mode: 'del', index: g.length - len, total: delCount, ch: g[len], text: fromStr });
      const delay = calcCharDelay(PACE.delCharMs, delCount, g[len], PACE.maxDelLineMs);
      if (!(await sleep(delay, gen))) return false;
    }
    return true;
  }

  async function animateType(slot, fullStr, prefixGraphemes, gen) {
    const g = splitGraphemes(fullStr);
    const typeCount = Math.max(0, g.length - prefixGraphemes);
    slot.setState('generating');
    slot.setContent(g.slice(0, prefixGraphemes).join(''), 'caret-gen');
    const waitMs = extHost.emitAnticipation('edit:seek', { slot, mode: 'gen', text: fullStr });
    if (waitMs > 0) {
      if (!(await sleep(waitMs, gen))) return false;
    }
    extHost.emit('edit:char', { slot, mode: 'gen', index: 0, total: typeCount, ch: '', text: fullStr });

    for (let len = prefixGraphemes + 1; len <= g.length; len++) {
      slot.setContent(g.slice(0, len).join(''), 'caret-gen');
      extHost.emit('edit:char', { slot, mode: 'gen', index: len - prefixGraphemes, total: typeCount, ch: g[len - 1], text: fullStr });
      const delay = calcCharDelay(PACE.genCharMs, typeCount, g[len - 1], PACE.maxGenLineMs);
      if (!(await sleep(delay, gen))) return false;
    }

    extHost.emit('line:complete', { slot, text: fullStr });

    // If camera panned horizontally on a long line, pause briefly to read the ending before smoothly gliding back
    const hadPan = slot.lastOverflowPx > 0;
    if (hadPan) {
      slot.setContent(fullStr, null, { keepPan: true });
      slot.setState('regenerated');
      if (!(await sleep(PACE.panReturnHoldMs, gen))) return false;
      slot.setContent(fullStr, null, { smoothReturn: true });
    } else {
      slot.setContent(fullStr, null);
      slot.setState('regenerated');
    }
    return true;
  }

  async function playInspectScene(scene, gen) {
    syncViewportDimensions();
    const lines = scene.afterLines || scene.beforeLines || [];
    if (lines.length === 0) return true;
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    const isSameFile = Boolean(state.currentFile && scene.file === state.currentFile);
    state.visualDedent = computeVisualDedent(lines, [], scene.kind || 'code');
    state.playingSceneType = 'inspect';

    setAccentDot('reading');
    if (!(await glideWindowTo(lines, 0, scene, gen, { isSameFile }))) return false;

    const realSlots = state.slots.filter((s) => !s.isFiller);
    if (realSlots.length === 0) return true;
    extHost.emit('scene:start', { wasStandby, file: scene.file, previewSlot: realSlots[0], isInspect: true });

    // Serene optical scan sweep over up to 5 focal lines (zero fake typing!)
    const stepStride = Math.max(1, Math.floor(realSlots.length / 5));
    const sampled = [];
    for (let i = 0; i < realSlots.length && sampled.length < 5; i += stepStride) {
      sampled.push(realSlots[i]);
    }
    for (let i = 0; i < sampled.length; i++) {
      // Yield immediately if a real edit arrived in the queue
      if (state.queue.some((q) => q.sceneType !== 'inspect')) break;
      const sl = sampled[i];
      sl.setState('scanning');
      extHost.emit('edit:scan', { slot: sl, index: i, total: sampled.length, file: scene.file });
      if (!(await sleep(240, gen))) return false;
      sl.setState('idle');
    }

    state.currentLines = [...lines];
    state.lastScene = scene;
    state.playingSceneType = '';
    refreshFloatingBadge();
    return true;
  }

  async function playScene(scene, gen) {
    if (scene.sceneType === 'inspect') {
      return await playInspectScene(scene, gen);
    }
    state.playingSceneType = 'edit';
    syncViewportDimensions();
    const N = state.windowSize;
    const beforeLines = scene.beforeLines || [];
    const afterLines = scene.afterLines || [];
    const wasStandby = !state.currentFile && state.currentLines.length === 0;
    const isSameFile = Boolean(state.currentFile && scene.file === state.currentFile);
    const isNewEmptyFile = beforeLines.length === 0;
    state.visualDedent = computeVisualDedent(beforeLines, afterLines, scene.kind || 'code');

    const ops = fastDiffLines(beforeLines, afterLines);
    const firstChange = ops.find((o) => o.type !== 'eq');
    const firstFocus = firstChange
      ? (firstChange.oldNo !== null ? firstChange.oldNo - 1 : Math.max(0, (firstChange.newNo ?? 1) - 1))
      : 0;
    const startWin = computeWindowStart(beforeLines.length, firstFocus, N);

    const sameVisibleSnapshot =
      isSameFile &&
      (scene.baseLineOffset || 0) === state.currentBaseOffset &&
      startWin === state.winStart &&
      beforeLines.length === state.currentLines.length &&
      beforeLines.every((l, idx) => l === state.currentLines[idx]) &&
      state.slots.slice(state.topPad).every((s) => !s.isFiller);

    setAccentDot('orig');
    if (sameVisibleSnapshot) {
      state.slots.forEach((s) => {
        if (!s.isFiller) s.setState('idle');
      });
    } else {
      if (!(await glideWindowTo(beforeLines, startWin, scene, gen, { isSameFile }))) return false;
    }

    const gapMs = isNewEmptyFile
      ? PACE.newFileGapMs
      : (isSameFile ? PACE.sameFileGapMs : PACE.stageGapMs);
    setAccentDot('wait');
    const previewSlotIdx = Math.min(state.slots.length - 1, Math.max(0, state.topPad + (firstFocus - state.winStart)));
    const previewSlot = state.slots[previewSlotIdx] || null;
    extHost.emit('scene:start', { wasStandby, file: scene.file, previewSlot, isNewEmptyFile });
    if (!(await sleep(gapMs, gen))) return false;

    let i = 0;
    let liveDelta = 0;
    while (i < ops.length) {
      if (ops[i].type === 'eq') { i++; continue; }

      const dels = [];
      const adds = [];
      while (i < ops.length && ops[i].type !== 'eq') {
        if (ops[i].type === 'del') dels.push({ op: ops[i] });
        else adds.push({ op: ops[i] });
        i++;
      }

      const plan = planChangeBlockSteps(dels, adds);

      for (const step of plan) {
        if (step.kind === 'rewrite') {
          const { delItem, addItem } = step;
          const liveIdx = (delItem.op.oldNo - 1) + liveDelta;
          if (!(await ensureLineInWindow(liveIdx, scene, gen))) return false;

          const slotIdx = state.topPad + (liveIdx - state.winStart);
          const slot = state.slots[slotIdx];
          if (!slot || slot.isFiller) continue;

          const og = splitGraphemes(delItem.op.text);
          const ng = splitGraphemes(addItem.op.text);
          const prefixG = smartCommonPrefixGraphemes(og, ng);

          if (prefixG < og.length) {
            setAccentDot('del');
            if (!(await animateBackspace(slot, delItem.op.text, prefixG, gen))) return false;
            if (!(await sleep(PACE.turnBeatMs, gen))) return false;
          }

          setAccentDot('gen');
          if (!(await animateType(slot, addItem.op.text, prefixG, gen))) return false;
          state.currentLines[liveIdx] = addItem.op.text;
          if (!(await sleep(170, gen))) return false;
        } else if (step.kind === 'delete') {
          const { delItem } = step;
          const liveIdx = (delItem.op.oldNo - 1) + liveDelta;
          if (!(await ensureLineInWindow(liveIdx, scene, gen))) return false;

          const slotIdx = state.topPad + (liveIdx - state.winStart);
          const slot = state.slots[slotIdx];
          if (!slot || slot.isFiller) continue;

          setAccentDot('del');
          if (!(await animateBackspace(slot, delItem.op.text, 0, gen))) return false;
          slot.setContent('', null);
          if (!(await sleep(140, gen))) return false;
          if (!(await deleteUpwardAt(slotIdx, gen))) return false;
          liveDelta -= 1;
          if (!(await sleep(170, gen))) return false;
        } else if (step.kind === 'insert') {
          const { addItem, beforeDel } = step;
          const targetIdx = beforeDel
            ? (beforeDel.op.oldNo - 1) + liveDelta
            : (addItem.op.newNo - 1);

          const targetSlotIdx = state.topPad + (targetIdx - state.winStart);
          if (targetSlotIdx < 0 || targetSlotIdx > state.windowSize) {
            if (!(await ensureLineInWindow(Math.max(0, targetIdx - 1), scene, gen))) return false;
          }

          setAccentDot('gen');
          const newSlot = await insertUpwardAt(targetIdx, gen);
          if (!newSlot) return false;
          liveDelta += 1;

          const isBlankInsert = !addItem.op.text || !addItem.op.text.trim().length;
          if (!isBlankInsert) {
            if (!(await animateType(newSlot, addItem.op.text, 0, gen))) return false;
          } else {
            newSlot.setContent('', null);
            newSlot.setState('idle');
          }
          const actualSlot = state.slots.indexOf(newSlot);
          const actualFileIdx = state.winStart + (actualSlot - state.topPad);
          if (actualFileIdx >= 0 && actualFileIdx < state.currentLines.length) {
            state.currentLines[actualFileIdx] = addItem.op.text;
          }
          if (!(await sleep(isBlankInsert ? 60 : 140, gen))) return false;
        }
      }
    }

    state.currentLines = [...afterLines];
    state.lastScene = scene;
    if (typeof scene.seq === 'number' && scene.seq > state.snappedSeq) {
      state.snappedSeq = scene.seq;
    }
    state.playingSceneType = '';
    setAccentDot('done');
    extHost.emit('scene:done', { file: scene.file });
    refreshLineNumbersAndFillers();
    return true;
  }

  function cancelOngoingAnimation() {
    state.runGen += 1;
    state.timers.forEach((id) => clearTimeout(id));
    state.timers = [];
    state.queue = [];
    state.processing = false;
  }

  // Instant, clean "Finale" render when AI stops or no active listener is running
  function snapToFinale(scene, { animateFade = true } = {}) {
    if (!scene) {
      if (state.processing || state.queue.length > 0) {
        cancelOngoingAnimation();
        extHost.emit('scene:finale', { animateFade: Boolean(animateFade) });
        reconcileApertureAtomic();
        setAccentDot(state.currentLines.length > 0 ? 'done' : 'idle');
      }
      return;
    }

    cancelOngoingAnimation();
    extHost.emit('scene:finale', { animateFade: Boolean(animateFade) });
    syncViewportDimensions();
    const N = state.windowSize;
    const beforeLines = scene.beforeLines || [];
    const afterLines = scene.afterLines || [];
    const ops = fastDiffLines(beforeLines, afterLines);

    // Focus the finale window on the edited lines in afterLines
    const changedNewNos = new Set();
    let focusIdx = Math.max(0, afterLines.length - 1);
    let firstChangedIdx = -1;
    for (const op of ops) {
      if (op.type === 'add' && typeof op.newNo === 'number') {
        changedNewNos.add(op.newNo - 1);
        if (firstChangedIdx < 0) firstChangedIdx = op.newNo - 1;
      }
    }
    if (firstChangedIdx >= 0) {
      focusIdx = firstChangedIdx;
    } else if (afterLines.length > 0) {
      const firstDel = ops.find((o) => o.type === 'del');
      if (firstDel && typeof firstDel.oldNo === 'number') {
        focusIdx = Math.min(afterLines.length - 1, Math.max(0, firstDel.oldNo - 1));
      } else {
        focusIdx = 0;
      }
    }

    state.currentFile = scene.file || '';
    state.currentKind = scene.kind || 'code';
    state.currentLang = scene.lang || 'ts';
    state.currentBaseOffset = scene.baseLineOffset || 0;
    state.currentLines = [...afterLines];
    state.visualDedent = computeVisualDedent(beforeLines, afterLines, state.currentKind);
    state.winStart = computeWindowStart(afterLines.length, focusIdx, N);
    state.lastScene = scene;
    if (typeof scene.seq === 'number' && scene.seq > state.snappedSeq) {
      state.snappedSeq = scene.seq;
    }

    reconcileApertureAtomic();

    // Softly highlight the finalized changed lines so the ending is immediately legible
    state.slots.forEach((slot, idx) => {
      if (slot.isFiller) return;
      const fileIdx = state.winStart + (idx - state.topPad);
      slot.setState(changedNewNos.has(fileIdx) ? 'regenerated' : 'idle');
    });

    if (animateFade) {
      track.style.opacity = '0.72';
      track.style.transition = 'opacity 220ms ease-out';
      void track.offsetHeight;
      track.style.opacity = '1';
    } else {
      track.style.transition = 'none';
      track.style.opacity = '1';
    }

    setAccentDot('done');
  }

  function enqueueScenes(scenes) {
    if (!Array.isArray(scenes) || scenes.length === 0) return;
    const hasEditIncoming = scenes.some((s) => s.sceneType !== 'inspect');
    if (hasEditIncoming) {
      // Real edits always supersede pending read-only inspect previews
      state.queue = state.queue.filter((q) => q.sceneType !== 'inspect');
    }
    for (const sc of scenes) {
      const isInspect = sc.sceneType === 'inspect';
      if (isInspect) {
        // Never interrupt or crowd out active/queued real edits with read_file scans
        if (state.processing && state.playingSceneType === 'edit') continue;
        if (state.queue.some((q) => q.sceneType !== 'inspect')) continue;
        // Keep only the freshest inspect preview
        state.queue = state.queue.filter((q) => q.sceneType !== 'inspect');
        state.queue.push(sc);
        continue;
      }
      state.lastScene = sc;
      const lastQueued = state.queue[state.queue.length - 1];
      if (lastQueued && lastQueued.sceneType !== 'inspect' && lastQueued.file === sc.file && lastQueued.baseLineOffset === sc.baseLineOffset) {
        state.queue[state.queue.length - 1] = { ...sc, beforeLines: lastQueued.beforeLines };
      } else {
        state.queue.push(sc);
      }
      while (state.queue.length > MAX_PENDING_QUEUE) {
        state.queue.shift();
      }
    }
    drainQueue();
  }

  async function drainQueue() {
    if (state.processing) return;
    state.processing = true;
    const gen = state.runGen;

    try {
      while (state.queue.length > 0 && gen === state.runGen) {
        const next = state.queue.shift();
        let ok = false;
        try {
          ok = await playScene(next, gen);
        } catch {
          // Never let a malformed scene freeze the queue permanently
          reconcileApertureAtomic();
          ok = true;
        }
        if (!ok || gen !== state.runGen) break;
        if (state.queue.length > 0) {
          if (!(await sleep(PACE.nextMs, gen))) break;
        }
      }
    } finally {
      if (gen === state.runGen) {
        state.processing = false;
        if (state.queue.length > 0) {
          setTimeout(drainQueue, 50);
        }
      }
    }
  }

  function resetForConversation(nextConv) {
    cancelOngoingAnimation();
    extHost.emit('conversation:reset', { convId: nextConv });
    state.convId = nextConv;
    state.lastSeq = 0;
    state.snappedSeq = 0;
    state.lastScene = null;
    state.agentActive = false;
    state.agentStatus = 'idle';
    state.activity = null;
    state.lastActivityId = '';
    state.playingSceneType = '';
    state.initialized = false;
    state.currentFile = '';
    state.currentLines = [];
    state.currentBaseOffset = 0;
    state.visualDedent = 0;
    state.winStart = 0;
    setAccentDot('idle');
    reconcileApertureAtomic();
  }

  function inferAgentActive(data, candidateScene) {
    if (typeof data?.agentActive === 'boolean') {
      return { active: data.agentActive, status: String(data.agentStatus || (data.agentActive ? 'running' : 'stopped')) };
    }
    // Backward-compatible fallback if older main.mjs hasn't restarted yet
    const ts = Number(candidateScene?.timestamp) || Number(state.lastScene?.timestamp) || 0;
    const fresh = ts > 0 && (Date.now() - ts) <= CLIENT_STALE_FALLBACK_MS;
    return { active: fresh, status: fresh ? 'inferred_active' : 'idle' };
  }

  // ---------- Polling Loop (Strict Main-Conversation Isolation + Lifecycle Finale Snap) ----------
  let pollTimer = null;
  function scheduleNextPoll() {
    clearTimeout(pollTimer);
    let interval = POLL_ACTIVE_MS;
    if (document.hidden) {
      interval = POLL_HIDDEN_MS;
    } else if (!state.agentActive && !state.processing && state.queue.length === 0) {
      interval = POLL_IDLE_MS;
    }
    pollTimer = setTimeout(pollOnce, interval);
  }

  async function pollOnce() {
    if (state.polling) return;
    state.polling = true;
    try {
      const conv = currentConv();
      if (conv !== state.convId) {
        resetForConversation(conv);
      }

      if (!state.initialized) {
        // Cold open: strictly fetch only scenes belonging to this main conversation (+ its own subagents)
        const params = new URLSearchParams();
        if (conv) params.set('conversationId', conv);
        const convData = await fetchJson(`/api/scenes?${params.toString()}`);
        const mine = Array.isArray(convData.scenes)
          ? convData.scenes.filter((s) => belongsToConv(s, conv))
          : [];
        const finaleCandidate =
          (convData.finaleScene && belongsToConv(convData.finaleScene, conv) ? convData.finaleScene : null) ||
          (mine.length > 0 ? mine[mine.length - 1] : null);
        let maxSeq = typeof convData.latestSeq === 'number' ? convData.latestSeq : 0;

        // Also sync global watermark once so subsequent delta polls never replay older other-conv scenes
        if (conv) {
          try {
            const globalData = await fetchJson('/api/scenes');
            if (typeof globalData.latestSeq === 'number' && globalData.latestSeq > maxSeq) {
              maxSeq = globalData.latestSeq;
            }
          } catch {
            // ignore
          }
        }

        const lc = inferAgentActive(convData, finaleCandidate);
        state.agentActive = lc.active;
        state.agentStatus = lc.status;
        state.lastSeq = maxSeq;
        state.initialized = true;
        syncAgentActivity(lc.active, convData.activity || null);

        if (!lc.active) {
          // AI is already stopped or no active listener -> snap straight to finale, zero ghost typing!
          if (finaleCandidate) {
            snapToFinale(finaleCandidate, { animateFade: false });
          }
        } else if (mine.length > 0) {
          // AI is actively editing right now -> play only the latest live scene
          enqueueScenes(mine.slice(-1));
        } else if (finaleCandidate) {
          snapToFinale(finaleCandidate, { animateFade: false });
        }
      } else {
        // Delta poll: pass rootConversationId (honored by new main.mjs, safely filtered client-side on old main.mjs)
        const params = new URLSearchParams();
        if (conv) params.set('rootConversationId', conv);
        if (state.lastSeq > 0) params.set('afterSeq', String(state.lastSeq));
        const data = await fetchJson(`/api/scenes?${params.toString()}`);

        if (typeof data.latestSeq === 'number' && data.latestSeq > state.lastSeq) {
          state.lastSeq = data.latestSeq;
        }
        const fresh = Array.isArray(data.scenes) ? data.scenes : [];
        const mine = fresh.filter((s) => belongsToConv(s, conv));
        if (fresh.length > 0) {
          const maxAny = fresh[fresh.length - 1].seq;
          if (typeof maxAny === 'number' && maxAny > state.lastSeq) {
            state.lastSeq = maxAny;
          }
        }

        const finaleCandidate =
          (data.finaleScene && belongsToConv(data.finaleScene, conv) ? data.finaleScene : null) ||
          (mine.length > 0 ? mine[mine.length - 1] : null) ||
          (state.queue.length > 0 ? state.queue[state.queue.length - 1] : null) ||
          state.lastScene;

        const lc = inferAgentActive(data, finaleCandidate);
        state.agentActive = lc.active;
        state.agentStatus = lc.status;
        syncAgentActivity(lc.active, data.activity || null);

        if (mine.length > 0) {
          // Always play newly captured live edits/scans even if Stop fired right before this poll!
          enqueueScenes(mine);
        } else if (!lc.active) {
          // Let any in-flight real edit finish playing gracefully before snapping to finale
          const targetSeq = Number(finaleCandidate?.seq || 0);
          if (!state.processing && state.queue.length === 0 && finaleCandidate && targetSeq !== state.snappedSeq) {
            snapToFinale(finaleCandidate, { animateFade: true });
          }
        }
      }
    } catch {
      // ignore transient network errors
    } finally {
      state.polling = false;
      scheduleNextPoll();
    }
  }

  document.addEventListener('visibilitychange', () => {
    extHost.emit('visibility:change', { hidden: document.hidden });
    if (!document.hidden) {
      extHost.loadDiscoveredExtensions();
      if (!state.polling) {
        clearTimeout(pollTimer);
        pollOnce();
      }
    }
  });

  let resizeDebounce = null;
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeDebounce);
    resizeDebounce = setTimeout(() => {
      const changedN = syncViewportDimensions();
      extHost.emit('viewport:resize', { width: viewport.clientWidth, height: viewport.clientHeight, rowHeight: state.exactRowH });
      const nextDedent = computeVisualDedent(state.currentLines, [], state.currentKind);
      const changedDedent = nextDedent !== state.visualDedent;
      if (changedDedent) state.visualDedent = nextDedent;
      const isStandby = !state.currentFile && state.currentLines.length === 0;
      const changedStandby = isStandby && shouldUseCompactStandby(state.windowSize) !== state.standbyCompact;
      if (!state.processing && (changedN || changedDedent || changedStandby)) {
        reconcileApertureAtomic();
      }
    }, 80);
  });
  ro.observe(viewport);

  reconcileApertureAtomic();
  // Wait briefly for sub-plugins to mount before first scene playback so scene:start is never missed
  Promise.race([
    extHost.loadDiscoveredExtensions(),
    new Promise((r) => setTimeout(r, 800)),
  ]).finally(() => {
    pollOnce();
  });
})();
