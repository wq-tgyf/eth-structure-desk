'use strict';

// Exact critically damped spring step. Retargeting retains both value and velocity.
function springStep(value, velocity, target, seconds, omega = 24) {
  const offset = value - target;
  const c = velocity + omega * offset;
  const decay = Math.exp(-omega * seconds);
  return {
    value: target + (offset + c * seconds) * decay,
    velocity: (velocity - omega * c * seconds) * decay,
  };
}

// 主题解析保持纯函数，便于离线测试；非法值一律回落到 auto。
function resolveTheme(mode, systemLight) {
  const selected = ['auto', 'dark', 'light'].includes(mode) ? mode : 'auto';
  return selected === 'auto' ? (systemLight ? 'light' : 'dark') : selected;
}

if (typeof module === 'object' && module.exports) module.exports = { springStep, resolveTheme };
if (typeof window !== 'undefined') window.Workspace = (() => {
  const dialog = document.querySelector('#preflight');
  const title = document.querySelector('#review-title');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const phone = matchMedia('(max-width: 760px)');
  let value = 0, velocity = 0, target = 0, frame = 0, last = 0, returnFocus = null;

  function paint() {
    const progress = Math.max(0, Math.min(1, value));
    const distance = (1 - progress) * (phone.matches ? 54 : 40);
    dialog.style.transform = phone.matches ? `translateY(${distance}px)` : `translateX(${distance}px)`;
    dialog.style.opacity = String(progress);
    dialog.style.setProperty('--sheet-scrim', String(progress));
  }
  function finish() {
    value = target; velocity = 0; frame = 0; last = 0; paint();
    if (!target && dialog.open) {
      dialog.close();
      document.body.classList.remove('has-sheet');
      if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    }
  }
  function tick(now) {
    const dt = last ? Math.min((now - last) / 1000, .064) : 1 / 60;
    last = now;
    ({ value, velocity } = springStep(value, velocity, target, dt));
    paint();
    if (Math.abs(value - target) < .001 && Math.abs(velocity) < .02) finish();
    else frame = requestAnimationFrame(tick);
  }
  function move(to) {
    target = to;
    if (motion.matches) { cancelAnimationFrame(frame); finish(); return; }
    if (!frame) { last = 0; frame = requestAnimationFrame(tick); }
  }
  function openReview() {
    if (dialog.open && target === 1) return;
    if (!dialog.open) {
      returnFocus = document.activeElement;
      value = 0; velocity = 0; paint();
      dialog.showModal();
      document.body.classList.add('has-sheet');
      document.querySelector('.sheet-body').scrollTop = 0;
      title.focus({ preventScroll: true });
    }
    move(1);
  }
  function closeReview() { if (dialog.open) move(0); }
  document.querySelectorAll('[data-open-review]').forEach(button => button.addEventListener('click', openReview));
  document.querySelector('#closeReview').addEventListener('click', closeReview);
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeReview(); });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')]
      .filter(element => element.getClientRects().length > 0);
    const first = controls[0], lastControl = controls[controls.length - 1];
    if (!first) return;
    if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement))) {
      event.preventDefault(); lastControl.focus();
    } else if (!event.shiftKey && (document.activeElement === lastControl || !controls.includes(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  });
  dialog.addEventListener('close', () => document.body.classList.remove('has-sheet'));
  motion.addEventListener('change', () => { if (dialog.open) move(target); });
  phone.addEventListener('change', () => { if (dialog.open) paint(); });

  const preferences = document.querySelector('#preferences');

  // 外观：自动跟随系统 / 深色 / 浅色。首帧由 index.html 内联脚本预设，这里只接管交互。
  const themeModes = ['auto', 'dark', 'light'];
  const themeButtons = [...document.querySelectorAll('[data-theme-choice]')];
  const systemLight = matchMedia('(prefers-color-scheme: light)');
  let themeMode = 'auto';
  try {
    const saved = localStorage.getItem('ethThemeMode');
    if (themeModes.includes(saved)) themeMode = saved;
  } catch { /* 隐私模式下不持久化，仍可在本次会话切换 */ }
  function applyTheme(mode, persist = false) {
    if (!themeModes.includes(mode)) mode = 'auto';
    themeMode = mode;
    const resolved = resolveTheme(mode, systemLight.matches);
    document.documentElement.dataset.theme = resolved;
    const scheme = document.querySelector('meta[name="color-scheme"]');
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (scheme) scheme.content = resolved;
    if (themeColor) themeColor.content = resolved === 'light' ? '#f4f4f6' : '#131315';
    themeButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.themeChoice === mode)));
    if (persist) {
      try { localStorage.setItem('ethThemeMode', mode); } catch { /* ignore */ }
    }
  }
  themeButtons.forEach(button => button.addEventListener('click', () => applyTheme(button.dataset.themeChoice, true)));
  systemLight.addEventListener('change', () => { if (themeMode === 'auto') applyTheme('auto'); });
  applyTheme(themeMode);

  document.addEventListener('pointerdown', event => { if (!preferences.contains(event.target)) preferences.open = false; });
  preferences.addEventListener('keydown', event => {
    if (event.key === 'Escape') { preferences.open = false; preferences.querySelector('summary').focus(); }
  });

  const links = [...document.querySelectorAll('.workspace-nav a')];
  const sections = links.map(link => document.querySelector(link.hash));
  function mark(section) {
    links.forEach(link => {
      if (link.hash === `#${section.id}`) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }
  links.forEach(link => link.addEventListener('click', () => {
    const section = document.querySelector(link.hash);
    if (section.tagName === 'DETAILS') section.open = true;
    mark(section);
  }));
  // Re-read DOM positions: holding a position intentionally reorders the sections.
  let navFrame = 0;
  window.addEventListener('scroll', () => {
    if (navFrame) return;
    navFrame = requestAnimationFrame(() => {
      navFrame = 0;
      const navHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--desk-nav-height')) || 0;
      const tapeBottom = document.querySelector('.tape').getBoundingClientRect().bottom;
      const edge = Math.max(navHeight, tapeBottom) + 100;
      const ordered = sections.map(section => ({ section, top: section.getBoundingClientRect().top })).sort((a,b) => a.top - b.top);
      const passed = ordered.filter(item => item.top <= edge);
      mark((passed[passed.length - 1] || ordered[0]).section);
    });
  }, { passive: true });
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  let lightFrame = 0, lit = null, point;
  document.addEventListener('pointermove', event => {
    if (motion.matches || !finePointer.matches) return;
    const surface = event.target.closest('.card,.position');
    if (lit && lit !== surface) lit.classList.remove('has-pointer');
    lit = surface;
    if (!surface) return;
    point = { x: event.clientX, y: event.clientY, surface };
    if (lightFrame) return;
    lightFrame = requestAnimationFrame(() => {
      lightFrame = 0;
      if (!point || point.surface !== lit) return;
      const rect = lit.getBoundingClientRect();
      lit.style.setProperty('--light-x', `${point.x - rect.left}px`);
      lit.style.setProperty('--light-y', `${point.y - rect.top}px`);
      lit.classList.add('has-pointer');
    });
  }, { passive: true });
  document.addEventListener('pointerleave', () => { if (lit) lit.classList.remove('has-pointer'); lit = null; });
  document.addEventListener('toggle', event => {
    const disclosure = event.target;
    if (motion.matches || !disclosure.open || !disclosure.matches('.card__conditions,#researchMeta details,.cost-settings')) return;
    const content = [...disclosure.children].find(element => element.tagName !== 'SUMMARY');
    if (content) content.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180, easing: 'cubic-bezier(.2,.7,.2,1)' });
  }, true);
  return { openReview, closeReview };
})();
