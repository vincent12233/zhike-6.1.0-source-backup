(() => {
  'use strict';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const timeLabels = { 'observed-at': '观测时间', 'event-at': '事件时间', 'recorded-at': '记录时间', 'legacy-recorded-at': '历史记录时间', 'stored-message-at': '历史消息记录时间', 'reviewed-at': '审核时间', 'applied-at': '应用时间', 'business-date': '业务日期' };
  const statusLabels = { unknown: '未注明', recorded: '已记录', retained: '已保留', 'content-cleared': '正文已清理', pending: '待处理', applied: '已应用', approved: '已批准', rejected: '已拒绝', conflict: '有冲突', review: '待复核', ignored: '已忽略', accepted: '已接受', create: '创建', update: '更新', restore: '恢复', soft_delete: '移入回收站', purge: '永久删除', completed: '已完成', committed: '已归并', undone: '已补偿撤销', fact_confirmed: '资料已确认', fact_rejected: '资料已拒绝', facts_updated: '资料已更新' };
  let active;
  function owns(view) { return active === view && view.panel.isConnected && view.drawer.classList.contains('open') && view.drawer.dataset.customerId === view.customerId; }
  function stop() { if (active) { active.request?.abort(); active.observer.disconnect(); active = null; } }
  function render(view) {
    if (!owns(view)) return;
    view.panel.innerHTML = `<div class="customer-360-section-title"><strong>客户生命周期记录</strong><span>已显示 ${view.events.length} / ${view.total} 条</span></div>
      <p class="panel-note">${esc(view.notice || '汇总已保存的发现、成员、私聊、资料审核与业务记录；不包含聊天正文。')}</p>
      ${view.unresolved ? `<p class="notice-line">${view.unresolved} 条历史手机号记录归属不明确，未自动关联。</p>` : ''}
      ${view.privateChats?.length ? `<section aria-label="普通 WS 私聊"><strong>普通 WS 私聊</strong><ul>${view.privateChats.map(chat => `<li>${esc(chat.accountName)} · 本机已存 ${esc(chat.messageCount)} 条消息索引 · 最早记录 ${esc(chat.earliestStoredAt || '时间未知')}</li>`).join('')}</ul></section>` : ''}
      <div class="timeline" data-lifecycle-events>${view.events.map(row => `<div class="timeline-row" data-lifecycle-event="${esc(row.id)}"><strong>${esc(row.title)}</strong> · ${esc(statusLabels[row.status] || row.status)}<br>
        <span>${esc(timeLabels[row.timeBasis] || '记录时间')}：${esc(row.at || '未知')}${row.precision === 'day' ? '（仅日期）' : ''}</span><br>
        <span class="panel-note">来源：${esc(row.source)}${row.identity === 'unique-legacy-phone' ? ' · 按唯一历史手机号关联' : ''}</span>
        <details><summary>查看关联编号</summary><p class="panel-note" style="overflow-wrap:anywhere">${Object.entries(row.related || {}).filter(([, value]) => value).map(([key, value]) => `${esc(({ table: '记录来源', recordId: '记录编号', accountId: '账号编号', conversationId: '会话编号', groupJid: '群组编号', analysisId: '分析编号', field: '字段', fields: '变更字段', survivorId: '保留主档编号', duplicateId: '归并来源编号', jobId: '任务编号', eventId: '事件编号', sourceEventId: '来源事件编号', customerId: '客户编号', eventType: '事件类型' })[key] || key)}：${esc(value)}`).join('<br>')}</p></details></div>`).join('') || '<div class="timeline-row">暂无可追溯记录</div>'}</div>
      <p role="status" data-lifecycle-status>${esc(view.error || (view.busy ? '正在读取记录…' : ''))}</p>
      <div class="v4-actions"><button type="button" class="btn" data-lifecycle-action="refresh" ${view.busy ? 'disabled' : ''}>重新读取</button>${view.cursor && !view.changed ? `<button type="button" class="btn" data-lifecycle-action="more" ${view.busy ? 'disabled' : ''}>加载更多</button>` : ''}</div>`;
  }
  async function load(view, more = false) {
    if (!owns(view) || view.busy) return;
    view.busy = true; view.error = ''; view.changed = false;
    if (!more) { view.privateChats = []; view.events = []; view.total = 0; view.cursor = ''; }
    view.request = new AbortController(); render(view);
    try {
      const response = await fetch(`/api/data-governance/customers/${encodeURIComponent(view.customerId)}/timeline?limit=20${more ? `&cursor=${encodeURIComponent(view.cursor)}` : ''}`, { cache: 'no-store', signal: view.request.signal });
      const result = await response.json();
      if (!owns(view)) return;
      if (!response.ok) { view.changed = result.code === 'CUSTOMER_TIMELINE_CHANGED'; throw new Error(result.error || '无法读取客户记录。'); }
      if (result.customerId !== view.customerId) throw new Error('客户记录归属不匹配，请重新读取。');
      view.events = more ? view.events.concat(result.events) : result.events;
      view.privateChats = result.ordinaryPrivateChats || [];
      view.total = result.total; view.cursor = result.nextCursor; view.notice = result.notice; view.unresolved = result.unresolvedLegacyRecords;
    } catch (error) { if (owns(view) && error.name !== 'AbortError') view.error = error.message || '无法读取客户记录。'; }
    finally { if (owns(view)) { view.busy = false; render(view); } }
  }
  function mount() {
    stop();
    const drawer = document.querySelector('#customerDrawer');
    const customerId = drawer?.dataset.customerId;
    if (!drawer?.classList.contains('open') || !customerId) return;
    drawer.querySelector('[data-customer-lifecycle]')?.remove();
    const panel = document.createElement('section');
    panel.className = 'customer-360-section zk-surface';
    panel.dataset.customerLifecycle = customerId;
    panel.setAttribute('aria-label', '客户生命周期记录');
    const anchor = drawer.querySelector('.drawer-actions');
    if (anchor) anchor.before(panel); else drawer.append(panel);
    const view = { drawer, customerId, panel, events: [], total: 0, cursor: '', busy: false };
    active = view;
    view.observer = new MutationObserver(() => { if (!owns(view) && active === view) { stop(); panel.remove(); } });
    view.observer.observe(drawer, { attributes: true, attributeFilter: ['class', 'data-customer-id'] });
    panel.addEventListener('click', event => { const action = event.target.closest('[data-lifecycle-action]')?.dataset.lifecycleAction; if (action) load(view, action === 'more'); });
    load(view);
  }
  document.addEventListener('zhike:customer-drawer-opened', mount);
})();
