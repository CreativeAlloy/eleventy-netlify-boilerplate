/*
  Bookshelf reader: turns one chapter article into pages.

  The article is laid out in CSS columns of a fixed height, one column per page.
  The viewport shows one column (portrait) or two (landscape: an open book), and a
  page turn slides the article sideways by one view. Without JavaScript (or without
  multi-column support) the chapter stays a normal, scrollable article.

  Page numbers are recomputed on every reflow (resize, font change, dyslexia font);
  the stable references are the § section numbers in the headings.
*/
(function () {
  'use strict';

  const reader = document.getElementById('book-reader');
  if (!reader || !window.CSS || !CSS.supports('column-width', '1px')) return;

  const stage = reader.querySelector('.book-stage');
  const viewport = reader.querySelector('.book-viewport');
  const article = reader.querySelector('.book-content');
  const topbar = reader.querySelector('.book-topbar');
  const statusbar = reader.querySelector('.book-statusbar');
  const pageCountEl = reader.querySelector('.book-page-count');
  const sectionEl = reader.querySelector('.book-current-section');
  const folioLeft = reader.querySelector('.book-folio-left');
  const folioRight = reader.querySelector('.book-folio-right');
  const turnPrev = reader.querySelector('.book-turn-prev');
  const turnNext = reader.querySelector('.book-turn-next');
  const stepPrev = reader.querySelector('.book-step-prev');
  const stepNext = reader.querySelector('.book-step-next');
  const dialog = document.getElementById('book-contents');

  const { book, chapterId, chapterTitle, chapterLabel, prev: prevUrl, next: nextUrl } = reader.dataset;
  const BOOKMARK_KEY = 'twa-bookmark:' + book;

  // Layout state
  let cols = 1;        // pages visible at once (1 or 2)
  let step = 0;        // width of one page plus the gap after it, in px
  let pages = 1;       // pages in this chapter
  let views = 1;       // page turns in this chapter (pages / cols, rounded up)
  let view = 0;        // current view index
  let marks = [];      // [{ page, label, title }] for each section start

  reader.classList.add('is-paged');

  /* ---------- Layout ---------- */

  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

  const MIN_SPREAD_PAGE = 340; // narrowest page (px) still shown as half of an open book

  // Screen height that ignores the mobile address bar. window.innerHeight grows and
  // shrinks as the bar slides away on scroll, which would repaginate the chapter on
  // every scroll; 100svh (the "small viewport", bar shown) stays put.
  const heightProbe = document.createElement('div');
  heightProbe.setAttribute('aria-hidden', 'true');
  heightProbe.style.cssText = 'position:absolute;top:0;left:0;width:0;height:100vh;height:100svh;visibility:hidden;pointer-events:none';
  document.body.appendChild(heightProbe);
  const screenH = () => heightProbe.offsetHeight || window.innerHeight;

  function layout() {
    // Room for the sheet: the stage minus the turn buttons (hidden on small screens)
    const btnW = (turnPrev.offsetWidth || 0) + (turnNext.offsetWidth || 0);
    const stageGap = parseFloat(getComputedStyle(stage).columnGap) || 0;
    const availW = stage.clientWidth - btnW - (btnW ? stageGap * 2 : 0);
    const chrome = topbar.offsetHeight + statusbar.offsetHeight + 24;
    const vh = screenH();
    const maxH = clamp(vh - chrome, 300, 1100);

    // An open book only in landscape, and only when both pages get a real width
    const spread = window.innerWidth > vh && availW >= MIN_SPREAD_PAGE * 2;
    cols = spread ? 2 : 1;
    reader.classList.toggle('is-spread', spread);

    // Pages keep printed-book proportions: about 1 wide to 1.45 tall in a spread,
    // and never taller than 1.75 times their width on a single page
    const pageW = Math.floor(spread ? Math.min(availW / 2, maxH / 1.3) : availW);
    const sheetH = Math.floor(Math.min(maxH, pageW * (spread ? 1.45 : 1.75)));
    const pad = Math.round(clamp(pageW * 0.08, 14, 52));
    const folio = 28; // room under the text for the page number
    const textW = pageW - pad * 2;
    const textH = sheetH - pad * 2 - folio;
    const gap = pad * 2; // the margins on both sides of the spine (or off-screen in single view)

    const s = reader.style;
    s.setProperty('--page-w', pageW + 'px');
    s.setProperty('--sheet-h', sheetH + 'px');
    s.setProperty('--pad', pad + 'px');
    s.setProperty('--text-w', textW + 'px');
    s.setProperty('--text-h', textH + 'px');
    s.setProperty('--gap', gap + 'px');
    s.setProperty('--cols', cols);

    step = textW + gap;
    // The last column ends flush with scrollWidth; columns are step apart
    pages = Math.max(1, Math.round((article.scrollWidth + gap) / step));
    views = Math.ceil(pages / cols);

    // Where each section starts
    const base = article.getBoundingClientRect().left;
    marks = [];
    const chapterHead = article.querySelector('.book-chapter-head');
    if (chapterHead) marks.push({ el: chapterHead, label: chapterLabel, title: chapterTitle });
    article.querySelectorAll('h2.book-section').forEach(h => {
      const num = h.querySelector('.book-section-num');
      const label = num ? num.textContent.trim() : '';
      const title = h.textContent.replace(label, '').trim();
      marks.push({ el: h, label, title });
    });
    marks.forEach(m => { m.page = pageOf(m.el, base); });
  }

  // Page index of an element inside the article (base: the article's left edge)
  function pageOf(el, base) {
    if (base === undefined) base = article.getBoundingClientRect().left;
    const x = el.getBoundingClientRect().left - base;
    return clamp(Math.floor((x + 2) / step), 0, pages - 1);
  }

  /* ---------- Turning ---------- */

  function show(v, animate) {
    view = clamp(v, 0, views - 1);
    article.classList.toggle('is-animating', !!animate);
    article.style.transform = `translateX(${-view * step * cols}px)`;
    update();
  }

  function next() {
    if (view < views - 1) show(view + 1, true);
    else if (nextUrl) location.href = nextUrl;
  }

  function prev() {
    if (view > 0) show(view - 1, true);
    else if (prevUrl) location.href = prevUrl + '#end';
  }

  function update() {
    const first = view * cols;
    const last = Math.min(first + cols, pages) - 1;

    pageCountEl.textContent = first === last
      ? `Page ${first + 1} of ${pages}`
      : `Pages ${first + 1}–${last + 1} of ${pages}`;

    // The current section is the last one that starts on or before the last visible page
    let current = marks[0];
    for (const m of marks) if (m.page <= last) current = m;
    sectionEl.textContent = current ? `${current.label} ${current.title}` : '';

    if (cols === 2) {
      folioLeft.textContent = first + 1;
      folioRight.textContent = last > first ? last + 1 : '';
    } else {
      folioLeft.textContent = '';
      folioRight.textContent = first + 1;
    }

    const atStart = view === 0 && !prevUrl;
    const atEnd = view >= views - 1 && !nextUrl;
    [turnPrev, stepPrev].forEach(b => { b.disabled = atStart; });
    [turnNext, stepNext].forEach(b => { b.disabled = atEnd; });
    turnPrev.setAttribute('aria-label', view === 0 && prevUrl ? 'Previous section' : 'Previous page');
    turnNext.setAttribute('aria-label', view >= views - 1 && nextUrl ? 'Next section' : 'Next page');

    saveBookmark(current);
  }

  /* ---------- Remember my place ---------- */

  let saveTimer;
  function saveBookmark(current) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(BOOKMARK_KEY, JSON.stringify({
          url: location.pathname,
          title: chapterTitle,
          label: current ? current.label : chapterLabel,
          section: current && current.el.tagName === 'H2' ? current.title : '',
          fraction: views > 1 ? view / (views - 1) : 0,
          at: Date.now()
        }));
      } catch (e) { /* storage unavailable or full */ }
    }, 300);
  }

  function readBookmark() {
    try { return JSON.parse(localStorage.getItem(BOOKMARK_KEY) || 'null'); }
    catch (e) { return null; }
  }

  /* ---------- Going to a place ---------- */

  function viewOf(el) { return Math.floor(pageOf(el) / cols); }

  // Returns true when the hash names a place in this chapter
  function goToHash(hash, animate) {
    if (!hash || hash === '#') return false;
    if (hash === '#end') { show(views - 1, animate); return true; }
    let target;
    try { target = document.getElementById(decodeURIComponent(hash.slice(1))); } catch (e) { return false; }
    if (!target || !article.contains(target)) return false;
    show(target.id === chapterId ? 0 : viewOf(target), animate);
    return true;
  }

  function bringReaderIntoView() {
    const r = reader.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight * 0.25) reader.scrollIntoView({ block: 'start' });
  }

  /* ---------- Reflow ---------- */

  // The first block of text that starts on the current view: the reader returns to
  // it after the pages are recomputed, rather than to a rounded fraction of the chapter
  const ANCHOR_BLOCKS = 'h2, h3, h4, p, li, blockquote, figure, table, pre, hr';
  function findAnchor() {
    const base = article.getBoundingClientRect().left;
    const firstPage = view * cols;
    const lastPage = firstPage + cols - 1;
    for (const el of article.querySelectorAll(ANCHOR_BLOCKS)) {
      const p = pageOf(el, base);
      if (p > lastPage) break;
      if (p >= firstPage) return el;
    }
    return null;
  }

  // Keep the reader on the same part of the text when pages are recomputed
  function relayout() {
    const fraction = views > 1 ? view / (views - 1) : 0;
    const anchor = view === 0 ? null : findAnchor();
    layout();
    show(anchor ? viewOf(anchor) : Math.round(fraction * (views - 1)), false);
  }

  let resizeTimer;
  function scheduleRelayout() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(relayout, 150);
  }

  // Only a real change of screen size repaginates: not the address bar sliding away,
  // nor the on-screen keyboard opening (both change only window.innerHeight)
  let lastW = window.innerWidth;
  let lastH = screenH();
  window.addEventListener('resize', () => {
    const w = window.innerWidth;
    const h = screenH();
    if (w === lastW && h === lastH) return;
    lastW = w;
    lastH = h;
    scheduleRelayout();
  });
  // The settings toggles (dyslexia font, outlines, dark mode) change body classes
  new MutationObserver(scheduleRelayout).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleRelayout);
  article.querySelectorAll('img').forEach(img => {
    if (!img.complete) img.addEventListener('load', scheduleRelayout, { once: true });
  });

  /* ---------- Input ---------- */

  [turnNext, stepNext].forEach(b => b.addEventListener('click', next));
  [turnPrev, stepPrev].forEach(b => b.addEventListener('click', prev));

  // Arrow keys turn pages while the reader fills the middle of the screen
  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    if (dialog && dialog.open) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const r = reader.getBoundingClientRect();
    const mid = window.innerHeight / 2;
    if (r.top > mid || r.bottom < mid) return;
    e.preventDefault();
    if (e.key === 'ArrowRight') next(); else prev();
  });

  // No swipe to turn: on phones it fired on ordinary diagonal scrolls. Pages turn
  // only with the buttons (and arrow keys).

  // Links to places inside this chapter (footnotes, contents) turn to that page
  function onSamePageLink(e) {
    const a = e.target.closest('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash) return;
    if (dialog && dialog.contains(a)) dialog.close();
    if (goToHash(url.hash, true)) {
      e.preventDefault();
      history.replaceState(null, '', url.hash);
      bringReaderIntoView();
    }
  }
  article.addEventListener('click', onSamePageLink);
  if (dialog) dialog.addEventListener('click', onSamePageLink);

  window.addEventListener('hashchange', () => { if (goToHash(location.hash, true)) bringReaderIntoView(); });

  // Tab focus or find-in-page can scroll the clipped viewport; turn to that page instead
  article.addEventListener('focusin', e => {
    viewport.scrollLeft = 0;
    const v = viewOf(e.target);
    if (v !== view) show(v, false);
  });
  viewport.addEventListener('scroll', () => {
    const s = viewport.scrollLeft;
    if (!s) return;
    viewport.scrollLeft = 0;
    show(Math.round((view * step * cols + s) / (step * cols)), false);
  });

  /* ---------- Contents dialog ---------- */

  const openBtn = reader.querySelector('.book-contents-open');
  const closeBtn = reader.querySelector('.book-contents-close');
  if (dialog && openBtn && typeof dialog.showModal === 'function') {
    openBtn.addEventListener('click', () => {
      dialog.showModal();
      const here = dialog.querySelector('[aria-current="page"] a');
      if (here) here.scrollIntoView({ block: 'center' });
    });
    if (closeBtn) closeBtn.addEventListener('click', () => dialog.close());
    // Click on the backdrop closes
    dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  } else if (openBtn) {
    openBtn.hidden = true;
  }

  /* ---------- Start ---------- */

  layout();
  if (goToHash(location.hash, false)) {
    bringReaderIntoView();
  } else {
    const mark = readBookmark();
    if (mark && mark.url === location.pathname && typeof mark.fraction === 'number') {
      show(Math.round(mark.fraction * (views - 1)), false);
    } else {
      show(0, false);
    }
  }
})();
