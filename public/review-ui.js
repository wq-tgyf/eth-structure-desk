'use strict';
window.PlanReview = (() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  const n = v => Number.isFinite(v) ? v.toLocaleString('zh-CN', { maximumFractionDigits: Math.max(3, deskMarket.digits) }) : '—';
  const time = t => new Date(t).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const KEY = deskMarket.key('ethResearchJournalV1');
  let adapter, snapshot, plans = [], inspection = null, signature = '', entries = [], storageError = '';
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(raw) || raw.some(x => !x || x.version !== 1 || !x.id ||
      !Number.isFinite(x.createdAt) || !Number.isFinite(x.expiresAt) || typeof x.thesis !== 'string' ||
      !['watch', 'pending'].includes(x.state) || (x.state === 'pending' && (!x.plan || !Array.isArray(x.plan.targets))))) throw new Error('invalid');
    entries = raw;
  } catch { storageError = '旧记录无法读取，已暂停写入以免覆盖；请先导出原始数据。'; }

  function costInput() {
    return Object.fromEntries([['equity', 'eq'], ['riskPct', 'risk'], ['feePct', 'feePct'], ['slippagePct', 'slippagePct'], ['fundingPct', 'fundingPct']]
      .map(([key, id]) => [key, $(`#${id}`).value]));
  }
  const account = () => Object.fromEntries(['dayLossPct', 'weekLossPct', 'openRiskPct', 'consecutiveLosses'].map(k => [k, $(`#${k}`).value]));
  function fresh() {
    const t = snapshot && snapshot.source && snapshot.source.quoteAt;
    return !!(snapshot && snapshot.review && snapshot.review.quality.ready && Number.isFinite(t) && Date.now() - t <= 30000 && Date.now() - t >= -5000 && !document.body.classList.contains('is-stale'));
  }
  function evaluate() {
    const result = TradeRisk.preflight({ plan: inspection, input: costInput(), account: account(), thesis: $('#reviewThesis').value, qualityReady: fresh() });
    const current = inspection && plans.find(p => p.id === inspection.id);
    if (inspection && (!current || Math.abs(current.entry - inspection.entry) >= 0.5 || Math.abs(current.stop - inspection.stop) >= 0.5)) result.reasons.push('结构点位已有变化，请重新选择预案；旧记录不会被改写');
    if (storageError) result.reasons.push(storageError);
    result.ready = result.reasons.length === 0;
    return result;
  }
  function refresh() {
    if (!adapter) return;
    const r = evaluate();
    $('#saveResearch').disabled = !r.ready;
    const s = r.sizing;
    const html = `${s.valid ? `<p>参考数量 <b>${n(s.qty)} ${deskMarket.symbol}</b> · 成本假设下止损损失 <b>${n(s.worstLoss)} USDT</b> · 第一目标净盈亏比 <b>${n(s.netRR)}:1</b></p>` : ''}
      ${inspection && inspection.confirmation ? `<p>选择时的已收盘检查快照：</p><ul>${inspection.confirmation.checks.map(c => `<li>${c.ok ? '通过' : '待确认'} · ${esc(c.text)}</li>`).join('')}</ul>` : ''}
      <ul>${r.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      <p>${r.ready ? '风险资料与成本门槛已填齐，可以记录研究预案；' : ''}<b>策略优势尚未验证，始终不代表实盘获准。</b></p>`;
    if (html !== signature) { $('#reviewResult').innerHTML = html; signature = html; }
  }
  function open(plan) {
    inspection = JSON.parse(JSON.stringify({ ...plan, selectedAt: Date.now(), quoteAt: snapshot && snapshot.source.quoteAt }));
    $('#reviewPlan').value = plan.id;
    Workspace.openReview();
    $('#frozenPlan').textContent = `预案 ${plan.id} · ${plan.side === 'long' ? '做多' : '做空'} · 参考入场 ${n(plan.entry)} · 硬止损 ${n(plan.stop)} · 目标 ${plan.targets.map(n).join(' / ')} · 到期 ${time(plan.validUntil)}（北京时间）。仅记录待触发研究，不自动填成真实持仓。`;
    refresh();
  }
  function render(d, current) {
    snapshot = d; plans = current;
    const select = $('#reviewPlan');
    const ids = plans.map(p => p.id).join('|');
    if (select.dataset.ids !== ids) {
      select.innerHTML = '<option value="">先选一份预案</option>' + plans.map(p => `<option value="${esc(p.id)}">${esc(p.id)} · ${esc(p.name)}</option>`).join('');
      select.dataset.ids = ids;
      if (inspection) select.value = inspection.id;
    }
    const review = d.review;
    if (review) {
      const q = review.quality;
      const evidence = review.evidence;
      if (!$('#researchQuote')) $('#researchMeta').innerHTML = `<div class="research-meta__summary"><p><b id="researchRegime"></b><span id="researchBasis"></span></p><p id="researchQuote"></p></div><p id="researchQuality"></p><details><summary>查看多空证据与数据完整性</summary><div id="researchEvidence"></div></details>`;
      const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
      text('#researchRegime', review.regime.label);
      text('#researchBasis', review.regime.basis);
      text('#researchQuote', q.quoteAt ? `报价 ${time(q.quoteAt)}（北京时间）` : '报价时间缺失');
      text('#researchQuality', `${q.ready ? '核心数据检查通过' : q.issues.join('；')} · 真实交易准入：未通过优势验证`);
      const detailHtml = `<p>偏上证据：${esc(evidence.up.join('；') || '暂无充分证据')}</p>
        <p>偏下证据：${esc(evidence.down.join('；') || '暂无充分证据')}</p>
        <p>反向 / 冲突：${esc(evidence.conflicts.join('；') || '未列出明显周期冲突，不等于没有风险')}</p>
        <p>缺失：${esc(evidence.missing.join('；'))}</p>
        <p>相关指标不折算为独立票数，不输出未经验证的上涨概率。</p>
        <p>已收盘截至（北京时间）：${['h1', 'h4', 'm15'].map(k => `${{ h1: '1H', h4: '4H', m15: '15m' }[k]} ${q.frames[k].lastClosedAt ? esc(time(q.frames[k].lastClosedAt)) : '缺失'}`).join('；')}。图表与技术细节可包含未收盘参考值。</p>
        ${(d.scenarios || []).map(x => `<p>${esc(x.title)}：${esc(x.action)}</p>`).join('')}
        ${d.context ? `<p>背景数据（独立更新）：${Object.entries(d.context.feeds).map(([key, feed]) => {
          const names = { 'okx:funding': '资金费', 'okx:oi': '未平仓量', 'okx:lsr': '账户比例', 'okx:oiHist': '持仓量历史', 'coingecko:global': '全市场', 'coingecko:btc': 'BTC 参考', 'alternative.me:fng': '情绪', 'farside:eth': 'ETF' };
          const states = { ready: '可用', stale: '沿用旧值', loading: '后台加载中', unavailable: '不可用' };
          return `${names[key] || esc(key)} ${states[feed.state] || esc(feed.state)}${feed.updatedAt ? `（${esc(time(feed.updatedAt))} 获取）` : ''}`;
        }).join('；')}。获取时间不等于数据的统计时点。</p>` : ''}`;
      if ($('#researchEvidence').innerHTML !== detailHtml) $('#researchEvidence').innerHTML = detailHtml;
    }
    refresh();
  }
  function renderEntries() {
    const html = entries.slice(-5).reverse().map(e => `<li><p><b>${e.state === 'watch' ? '观望' : `研究预案 ${esc(e.plan.id)}`}</b> · ${esc(time(e.createdAt))}</p>
      <p>${esc(e.thesis)}</p><p>${e.plan ? `入场 ${n(e.plan.entry)} / 止损 ${n(e.plan.stop)} / 目标 ${e.plan.targets.map(n).join(' / ')}；` : ''}有效至 ${esc(time(e.expiresAt))}。${Date.now() >= e.expiresAt ? '已到期，待复盘' : '未评定结果'}；不代表成交。</p></li>`).join('');
    if ($('#journal').innerHTML !== html) $('#journal').innerHTML = html;
    $('#journalEmpty').hidden = entries.length > 0;
  }
  function append(entry) {
    if (storageError) throw new Error(storageError);
    const next = [...entries, entry];
    localStorage.setItem(KEY, JSON.stringify(next));
    entries = next;
    $('#reviewMessage').textContent = '已在当前浏览器保存原始判断；未下单，也未修改持仓。';
    renderEntries(); refresh();
  }
  function init(a) {
    adapter = a;
    $('#reviewPlan').addEventListener('change', e => {
      const p = plans.find(x => x.id === e.target.value);
      if (p) open(p); else { inspection = null; $('#frozenPlan').textContent = '选择后保留当时点位与到期时间，轮询不会偷偷改变止损或目标。'; refresh(); }
    });
    for (const id of ['reviewThesis', 'dayLossPct', 'weekLossPct', 'openRiskPct', 'consecutiveLosses']) $(`#${id}`).addEventListener('input', refresh);
    for (const id of ['feePct', 'slippagePct', 'fundingPct']) $(`#${id}`).addEventListener('input', () => { adapter.recalculate(); refresh(); });
    $('#reviewForm').addEventListener('submit', e => {
      e.preventDefault();
      const r = evaluate();
      if (!r.ready) { refresh(); return; }
      try { append(TradeRisk.record({ plan: inspection, thesis: $('#reviewThesis').value, price: snapshot.price.last,
        review: { ...r, account: account(), dataTime: snapshot.source.quoteAt, regime: snapshot.review.regime } })); }
      catch (error) { $('#reviewMessage').textContent = error.name === 'QuotaExceededError' ? '浏览器空间不足，请先导出备份；原记录未改动' : '保存失败：' + error.message; }
    });
    $('#saveWatch').addEventListener('click', () => {
      const thesis = $('#reviewThesis').value.trim();
      if (!thesis) { $('#reviewMessage').textContent = '先填写观望依据'; return; }
      try { append(TradeRisk.record({ thesis, price: fresh() ? snapshot.price.last : null,
        review: { dataReady: fresh(), note: '未申请新增风险；没有完成的账户资料不算通过' } })); }
      catch (error) { $('#reviewMessage').textContent = error.name === 'QuotaExceededError' ? '浏览器空间不足，请先导出备份；原记录未改动' : '保存失败：' + error.message; }
    });
    $('#exportJournal').addEventListener('click', () => {
      const raw = storageError ? localStorage.getItem(KEY) : JSON.stringify(entries, null, 2);
      const url = URL.createObjectURL(new Blob([raw || '[]'], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = `${deskMarket.symbol.toLowerCase()}-research-${new Date().toISOString().slice(0, 10)}.json`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    renderEntries(); refresh();
    setInterval(() => { refresh(); if (entries.length) renderEntries(); }, 1000);
  }
  return { init, render, open, costInput };
})();
