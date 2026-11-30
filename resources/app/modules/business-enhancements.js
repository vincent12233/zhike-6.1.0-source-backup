(() => {
  'use strict';
  const host = () => window.__zhikeRegistryHost;
  const view = document.querySelector('#viewContainer');
  if (!view) return;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clone = value => JSON.parse(JSON.stringify(value));
  const normalizePhone = value => { const digits = String(value ?? '').replace(/\D/g, ''); return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits; };
  const recordCustomerIds = state => new Set((state.customers || []).filter(c => !c.deleted).map(c => String(c.id)));
  const recordsFor = kind => {
    const state = host()?.state;
    if (!state) return [];
    const ids = recordCustomerIds(state), phones = new Set((state.customers || []).filter(c => !c.deleted).flatMap(c => [c.phone, c.rawPhone].map(normalizePhone)).filter(Boolean));
    const list = kind === 'ticket' ? state.tickets : state.deposits;
    return (list || []).filter(record => ids.has(String(record.customerId)) || phones.has(normalizePhone(record.phone))).slice(0, 200);
  };
  const businessSignature = (record, kind) => {
    if (kind === 'ticket' && window.ZhikeTicketRecords?.ticketRecordKey) return window.ZhikeTicketRecords.ticketRecordKey(record);
    const clean = value => String(value ?? '').trim().toLocaleLowerCase();
    const owner = clean(record?.customerId || record?.customer || record?.phone);
    const date = clean(String(record?.date || '').slice(0, 10));
    const note = clean(record?.note);
    return kind === 'ticket'
      ? [owner, date, clean(record?.product || '未指定'), clean(record?.direction || ''), note].join('|')
      : [owner, date, Number(record?.amount) || 0, clean(record?.currency || 'INR'), note].join('|');
  };
  const labelFor = kind => kind === 'ticket' ? '跟票' : '入金';
  const fieldMarkup = kind => kind === 'ticket'
    ? '<label class="business-batch-field"><input type="checkbox" data-biz-field="date"><span>统一日期</span><input type="date" data-biz-value="date"></label><label class="business-batch-field"><input type="checkbox" data-biz-field="product"><span>统一产品/代码</span><input data-biz-value="product" placeholder="留空不修改"></label><label class="business-batch-field"><input type="checkbox" data-biz-field="direction"><span>统一方向</span><select data-biz-value="direction"><option>买入</option><option>卖出</option><option>关注</option></select></label><label class="business-batch-field"><input type="checkbox" data-biz-field="note"><span>统一备注</span><input data-biz-value="note" placeholder="留空不修改"></label>'
    : '<label class="business-batch-field"><input type="checkbox" data-biz-field="date"><span>统一日期</span><input type="date" data-biz-value="date"></label><label class="business-batch-field"><input type="checkbox" data-biz-field="amount"><span>统一金额</span><input type="number" min="0" data-biz-value="amount" placeholder="留空不修改"></label><label class="business-batch-field"><input type="checkbox" data-biz-field="currency"><span>统一币种</span><select data-biz-value="currency"><option>INR</option><option>USD</option><option>CNY</option></select></label><label class="business-batch-field"><input type="checkbox" data-biz-field="note"><span>统一备注</span><input data-biz-value="note" placeholder="留空不修改"></label>';
  let pendingBatch = null;
  function openBatchSelector(kind) {
    const rows = recordsFor(kind), label = labelFor(kind);
    if (!rows.length) { host()?.toast(`当前没有可批量编辑的${label}记录`, 'x'); return; }
    const state = host().state;
    const customer = id => (state.customers || []).find(c => String(c.id) === String(id));
    const list = rows.map(record => { const c = customer(record.customerId), recordDate = kind === 'ticket' ? (window.ZhikeTicketRecords?.effectiveTicketDate?.(record) || record.date) : record.date; return `<label class="business-batch-record"><input type="checkbox" data-biz-record="${esc(record.id)}"><span><strong>${esc(c?.name || record.customer || '未关联客户')}</strong> · ${esc(recordDate || '未记录')} · ${esc(kind === 'ticket' ? record.product || '未指定' : String(record.amount ?? 0) + ' ' + (record.currency || 'INR'))}<small>${esc(record.note || '')}</small></span></label>`; }).join('');
    host().openModal(`批量编辑${label}`, `选择记录后设置需要统一修改的字段，其他字段保持原值。最多展示 ${rows.length} 条。`, `<div class="business-batch-list">${list}</div><div class="business-batch-fields">${fieldMarkup(kind)}</div><div class="notice-line">系统会在写入前检查完全重复记录；不同票据和不同入金不会互相拦截。</div>`, `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-be-action="batch-preview-business" data-kind="${kind}">预览变更</button>`);
  }
  function readBatchDraft(kind) {
    const selected = [...document.querySelectorAll('[data-biz-record]:checked')].map(input => String(input.dataset.bizRecord));
    if (!selected.length) throw new Error('请先选择至少一条记录');
    const fields = {};
    document.querySelectorAll('[data-biz-field]:checked').forEach(input => {
      const key = input.dataset.bizField, value = document.querySelector(`[data-biz-value="${key}"]`)?.value ?? '';
      if (key === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('统一日期格式无效');
      if (key === 'amount' && (!value || !Number.isFinite(Number(value)) || Number(value) <= 0)) throw new Error('统一金额必须大于 0');
      fields[key] = key === 'amount' ? Number(value) : String(value).trim();
    });
    if (!Object.keys(fields).length) throw new Error('请至少选择一个需要修改的字段');
    return { kind, selected, fields };
  }
  function previewBatch(kind) {
    try {
      const draft = readBatchDraft(kind), state = host().state, list = kind === 'ticket' ? state.tickets : state.deposits, selected = list.filter(record => draft.selected.includes(String(record.id))), after = selected.map(record => { if (kind !== 'ticket') return { ...record, ...draft.fields }; const next = { ...record, ...draft.fields }; const previousDirection = window.ZhikeTicketRecords?.normalizeDirection?.(record.direction) || record.direction; const direction = window.ZhikeTicketRecords?.normalizeDirection?.(next.direction) || next.direction; if (direction !== previousDirection || direction === '关注') { next.buyDate = ''; next.sellDate = ''; } if (Object.hasOwn(draft.fields, 'date')) { if (direction === '买入') next.buyDate = draft.fields.date; else if (direction === '卖出') next.sellDate = draft.fields.date; } return window.ZhikeTicketRecords?.normalizeTicketRecord?.(next) || next; });
      const selectedIds = new Set(draft.selected), signatureOwners = new Map(), conflicts = [];
      for (const candidate of after) {
        const signature = businessSignature(candidate, kind), owner = signatureOwners.get(signature);
        if (owner && String(owner.id) !== String(candidate.id)) conflicts.push(candidate);
        else signatureOwners.set(signature, candidate);
        if (list.some(record => !selectedIds.has(String(record.id)) && businessSignature(record, kind) === signature)) conflicts.push(candidate);
      }
      pendingBatch = { ...draft, before: selected.map(clone), after, conflicts: conflicts.map(clone) };
      const label = labelFor(kind), names = after.slice(0, 20).map((record, index) => `<span class="batch-preview-name">${esc(record.customer || record.phone || record.id)} · ${esc(String(selected[index].date || ''))} → ${esc(String(record.date || ''))}</span>`).join('');
      host().openModal(`确认批量编辑${label}`, `将修改 ${after.length} 条记录${conflicts.length ? `，发现 ${conflicts.length} 条会形成完全重复` : ''}`, `<div class="batch-preview-summary"><div><span>已选择</span><strong>${after.length}</strong></div><div><span>完全重复</span><strong>${conflicts.length}</strong></div><div><span>字段</span><strong>${Object.keys(draft.fields).length}</strong></div></div><div class="batch-preview-list">${names}</div>${conflicts.length ? '<div class="notice-line danger-line">存在完全重复记录，本次操作已阻止写入。</div>' : ''}`, `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-be-action="batch-apply-business" data-kind="${kind}" ${conflicts.length ? 'disabled' : ''}>确认并执行</button>`);
    } catch (error) { host()?.toast(error.message, 'x'); }
  }
  async function applyBatch(kind) {
    if (!pendingBatch || pendingBatch.kind !== kind || pendingBatch.conflicts.length) return;
    const h = host(), state = h.state, list = kind === 'ticket' ? state.tickets : state.deposits, ids = new Set(pendingBatch.selected);
    if (!await h.snapshotBeforeWrite(`批量编辑${labelFor(kind)}前自动快照`)) return;
    const before = pendingBatch.before, after = pendingBatch.after.map(clone), settingsBefore = clone(state.settings), activitiesBefore = clone(state.activities || []), now = new Date().toISOString();
    try {
      for (const beforeRecord of before) {
        const current = list.find(record => String(record.id) === String(beforeRecord.id));
        if (!current || JSON.stringify(current) !== JSON.stringify(beforeRecord)) throw new Error('预览后记录已发生变化，请重新打开批量编辑。');
      }
      for (const record of list) { const index = pendingBatch.selected.indexOf(String(record.id)); if (index >= 0) Object.assign(record, pendingBatch.after[index]); }
      state.settings.businessBatchUndo = { kind, createdAt: now, before, after, ids: [...ids] };
      h.persist(); h.activity(`批量编辑${labelFor(kind)} ${after.length} 条`); await h.flushStateWrites(); pendingBatch = null; h.closeModal(); h.render(); h.toast(`已保存 ${after.length} 条${labelFor(kind)}记录，可撤销本次批量编辑`);
    } catch (error) {
      list.forEach(record => { const index = before.findIndex(item => String(item.id) === String(record.id)); if (index >= 0) Object.assign(record, before[index]); }); state.settings = settingsBefore; state.activities = activitiesBefore;
      h.persist(); h.render(); h.toast(`批量编辑失败，已恢复原记录：${error.message || '保存失败'}`, 'x');
    }
  }
  async function undoBatch(kind) {
    const h = host(), undo = h.state.settings.businessBatchUndo;
    if (!undo || undo.kind !== kind) { h.toast('没有可撤销的批量编辑'); return; }
    if (!confirm(`撤销上次批量编辑的 ${undo.before.length} 条${labelFor(kind)}记录？`)) return;
    if (!await h.snapshotBeforeWrite(`撤销批量编辑${labelFor(kind)}前自动快照`)) return;
    const list = kind === 'ticket' ? h.state.tickets : h.state.deposits, beforeRecords = clone(list), beforeSettings = clone(h.state.settings), beforeActivities = clone(h.state.activities || []);
    try { for (const before of undo.before) { const current = list.find(record => String(record.id) === String(before.id)); if (current) Object.assign(current, before); } h.state.settings.businessBatchUndo = null; h.persist(); h.activity(`撤销批量编辑${labelFor(kind)} ${undo.before.length} 条`); await h.flushStateWrites(); h.render(); h.toast(`已撤销批量编辑，恢复 ${undo.before.length} 条记录`); } catch (error) { h.state.tickets = kind === 'ticket' ? beforeRecords : h.state.tickets; h.state.deposits = kind === 'deposit' ? beforeRecords : h.state.deposits; h.state.settings = beforeSettings; h.state.activities = beforeActivities; h.persist(); h.render(); h.toast(`撤销失败：${error.message || '保存失败'}`, 'x'); }
  }
  let mergeSession = null, mergeMutationBusy = false;
  const mergeRoot = session => document.querySelector('#customerMergeDialog') === session?.root
    && host() === session.host && session.host.state.view === session.view
    && !document.querySelector('#modalBackdrop')?.classList.contains('hidden') && mergeSession === session;
  const mergeValue = (session, selector) => session.root.querySelector(selector)?.value || '';
  const mergeNotice = (session, message) => { if (mergeRoot(session)) session.root.querySelector('[data-merge-notice]').textContent = message; };
  function mergeControls(session) {
    if (!mergeRoot(session)) return;
    const frozen = session.committing || session.committed;
    session.root.querySelectorAll('select,input,textarea').forEach(element => { element.disabled = frozen || session.loading; });
    session.root.querySelector('[data-be-action="merge-preview"]').disabled = frozen || session.loading || session.previewing || !session.hasCandidates;
    session.root.querySelector('[data-be-action="merge-confirm"]').disabled = frozen || !session.preview || session.preview.blocked;
    session.root.querySelector('[data-be-action="merge-reload"]').disabled = session.committing || session.committed || session.loading;
    session.root.querySelector('[data-be-action="merge-refresh-state"]').hidden = !session.committed;
  }
  function invalidateMergePreview(session) {
    if (!mergeRoot(session) || session.loading || session.committing || session.committed) return;
    session.request += 1; session.preview = null; session.previewing = false;
    session.root.querySelector('[data-merge-preview]').innerHTML = '';
    mergeNotice(session, '选择或原因已变更，请重新生成预览。'); mergeControls(session);
  }
  async function mergeRequest(path, body, version) {
    const response = await fetch('/api/crm/customer-merges' + path, body === undefined ? { cache: 'no-store' }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-State-Version': version }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || result.message || '客户合并服务暂不可用，请重试。');
    return result;
  }
  function mergePair(session) {
    if (session.undo) return { mergeId: mergeValue(session, '#mergeUndoId') };
    return { survivorId: mergeValue(session, '#mergeSurvivor'), duplicateId: mergeValue(session, '#mergeDuplicate') };
  }
  function renderMergeSource(session) {
    const survivorId = mergeValue(session, '#mergeSurvivor');
    const group = session.groups.find(item => item.customers.some(row => !row.deleted && String(row.id) === survivorId));
    const rows = (group?.customers || []).filter(row => row.deleted === true && !session.mergedIds.has(String(row.id)));
    session.root.querySelector('#mergeDuplicate').innerHTML = rows.map(row => `<option value="${esc(row.id)}">${esc(row.name || row.id)} · ${esc(row.id)} · ${esc(row.rawPhone || row.phone || '')}</option>`).join('');
    session.hasCandidates = rows.length > 0;
  }
  async function loadMergeCatalog(session) {
    if (!mergeRoot(session) || session.loading || session.committing || session.committed) return;
    invalidateMergePreview(session);
    const request = ++session.request; session.loading = true; session.hasCandidates = false; mergeControls(session);
    mergeNotice(session, '正在读取服务端客户与合并记录…');
    try {
      await session.host.flushStateWrites();
      if (!mergeRoot(session) || request !== session.request) return;
      if (await session.host.refreshState() !== true) throw new Error('主界面版本刷新未完成，请重试刷新清单。');
      if (!mergeRoot(session) || request !== session.request) return;
      const result = await mergeRequest('');
      if (!mergeRoot(session) || request !== session.request) return;
      if (!Array.isArray(result.candidates) || !Array.isArray(result.merges)) throw new Error('服务端合并清单格式异常，未启用操作。');
      session.merges = result.merges.filter(row => row.status === 'committed');
      session.mergedIds = new Set(session.merges.map(row => String(row.duplicateId)));
      session.groups = result.candidates.filter(group => Array.isArray(group.customers));
      const customerOption = row => `<option value="${esc(row.id)}">${esc(row.name || row.id)} · ${esc(row.id)} · ${esc(row.rawPhone || row.phone || '')}</option>`;
      const form = session.root.querySelector('[data-merge-form]');
      if (session.undo) {
        session.merges.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        form.innerHTML = `<label class="filter-field"><span>已完成的合并（最近优先）</span><select id="mergeUndoId">${session.merges.map(row => `<option value="${esc(row.id)}">${esc(row.createdAt)} · ${esc(row.duplicateId)} → ${esc(row.survivorId)}</option>`).join('')}</select></label>`;
        session.hasCandidates = session.merges.length > 0;
      } else {
        const active = session.groups.filter(group => group.customers.some(row => row.deleted === true && !session.mergedIds.has(String(row.id))))
          .flatMap(group => group.customers.filter(row => !row.deleted));
        form.innerHTML = `<label class="filter-field"><span>保留的活动主档</span><select id="mergeSurvivor">${active.map(customerOption).join('')}</select></label><label class="filter-field"><span>合并的历史已删除重复档</span><select id="mergeDuplicate"></select></label>`;
        renderMergeSource(session);
      }
      form.insertAdjacentHTML('beforeend', '<label class="filter-field"><span>人工核实原因（必填）</span><textarea id="mergeReason" maxlength="500" rows="3" placeholder="说明为何确认是同一客户，或为何需要撤销"></textarea></label>');
      mergeNotice(session, session.hasCandidates ? '请选择一对客户或一条合并记录，填写核实原因后预览。'
        : session.undo ? '服务端没有可撤销的已完成合并。旧版本整份备份不能用于撤销。' : '服务端没有可合并的活动主档与同号历史重复档。');
    } catch (error) { if (request === session.request) mergeNotice(session, error.message || '读取合并清单失败。'); }
    finally { if (request === session.request) { session.loading = false; mergeControls(session); } }
  }
  async function openMergeWizard(undo = false) {
    if (mergeMutationBusy) { host()?.toast('客户合并正在提交，请等待服务回执。', 'x'); return; }
    const h = host(); if (!h || !['customers', 'quality'].includes(h.state.view)) return;
    const session = { host: h, view: h.state.view, undo, request: 0, preview: null, hasCandidates: false, groups: [], merges: [], mergedIds: new Set() };
    mergeSession = session;
    h.openModal(undo ? '撤销服务端客户合并' : '合并历史重复客户', undo ? '服务端核对本次合并后的变更；发生冲突时保留现有记录。' : '仅将同一可靠手机号的历史已删除重复档关联到活动主档，每次处理一对客户。',
      `<div id="customerMergeDialog"><div class="notice-line">${undo ? '只撤销选中合并实际改过的关联。后续新增或修改的资料由服务端检查，不能用旧备份覆盖。' : '保留活动主档字段，冲突值不会覆盖人工资料。历史完整原值保留在源档和合并记录中。'} </div><div data-merge-form class="merge-members"></div><p data-merge-notice role="status" aria-live="polite"></p><div data-merge-preview></div><div class="modal-footer"><button class="btn" data-be-action="merge-reload">刷新清单</button><button class="btn" data-be-action="merge-preview" disabled>生成${undo ? '撤销' : '合并'}预览</button><button class="btn primary" data-be-action="merge-confirm" disabled>确认${undo ? '撤销' : '合并'}</button><button class="btn" data-be-action="merge-refresh-state" hidden>重试刷新主界面</button></div></div>`, '<button class="btn" data-action="close-modal">关闭</button>');
    session.root = document.querySelector('#customerMergeDialog');
    session.root.addEventListener('change', event => {
      if (event.target.id === 'mergeSurvivor' && !session.loading && !session.committing && !session.committed) renderMergeSource(session);
      invalidateMergePreview(session);
    });
    session.root.addEventListener('input', () => invalidateMergePreview(session));
    await loadMergeCatalog(session);
  }
  async function previewMerge(session) {
    if (!mergeRoot(session) || session.loading || session.previewing || session.committing || session.committed || !session.hasCandidates) return;
    const pair = mergePair(session), reason = mergeValue(session, '#mergeReason').trim();
    if (!reason || reason.length > 500 || Object.values(pair).some(value => !value) || (!session.undo && pair.survivorId === pair.duplicateId)) { mergeNotice(session, '请选择有效记录并填写 1–500 字人工核实原因。'); return; }
    invalidateMergePreview(session);
    const request = ++session.request; session.previewing = true; mergeControls(session); mergeNotice(session, '正在核对关联记录、人工字段和冲突…');
    try {
      await session.host.flushStateWrites();
      if (!mergeRoot(session) || request !== session.request) return;
      const version = String(session.host.getStateVersion());
      const result = await mergeRequest(session.undo ? '/undo-preview' : '/preview', { ...pair, reason }, version);
      if (!mergeRoot(session) || request !== session.request) return;
      const preview = result.preview;
      if (!preview || !Array.isArray(preview.blockers) || !Array.isArray(preview.fieldConflicts)
          || !preview.counts || typeof preview.counts !== 'object' || Array.isArray(preview.counts)
          || !result.previewToken || String(result.version) !== version
          || (session.undo && preview.mergeId !== pair.mergeId)
          || (!session.undo && (preview.survivorId !== pair.survivorId || preview.duplicateId !== pair.duplicateId))) throw new Error('服务端预览范围或版本不匹配，请重新预览。');
      const blockers = [...preview.blockers];
      if (!session.undo && preview.policy !== 'keep-survivor') blockers.push({ code: 'UNKNOWN_POLICY', message: '无法确认人工字段保留规则。' });
      const expiresAt = Date.parse(preview.expiresAt || result.expiresAt || '');
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) blockers.push({ code: 'PREVIEW_EXPIRED', message: '本次预览已过期或缺少有效期限。' });
      const valueText = value => typeof value === 'string' ? value : JSON.stringify(value ?? null);
      const counts = Object.entries(preview.counts).map(([key, value]) => `<tr><td>${esc(key)}</td><td>${esc(valueText(value))}</td></tr>`).join('');
      const conflicts = preview.fieldConflicts.map(row => `<tr><td>${esc(row.field)}</td><td>${esc(valueText(row.survivorValue))}</td><td>${esc(valueText(row.duplicateValue))}</td></tr>`).join('');
      session.root.querySelector('[data-merge-preview]').innerHTML = `<p><strong>${esc(preview.duplicateId || '')} → ${esc(preview.survivorId || '')}</strong> · ${esc(preview.canonicalPhone || '')}</p><div class="table-scroll"><table class="data-table"><thead><tr><th>关联范围</th><th>影响数量</th></tr></thead><tbody>${counts || '<tr><td colspan="2">无关联记录变更</td></tr>'}</tbody></table></div>${conflicts ? `<p>以下字段保留活动主档值；源档完整原值仍保留。</p><div class="table-scroll"><table class="data-table"><thead><tr><th>字段</th><th>保留主档值</th><th>历史重复档值</th></tr></thead><tbody>${conflicts}</tbody></table></div>` : '<p>未发现需要展示的字段冲突。</p>'}${blockers.length ? `<div class="notice-line danger-line" role="alert">${blockers.map(row => `<p>${esc(row?.code || 'UNKNOWN_BLOCKER')}：${esc(row?.message || '服务端报告未说明的风险，操作已阻止。')}</p>`).join('')}</div>` : ''}<p>预览有效期：${esc(preview.expiresAt || result.expiresAt || '未知')}。确认前再次检查数据版本。</p>`;
      session.preview = { token: result.previewToken, version, expiresAt, blocked: blockers.length > 0, request };
      mergeNotice(session, blockers.length ? '存在阻塞项，不能提交。请处理后刷新清单。' : '预览已生成，请核对后单独点击确认。');
    } catch (error) { if (request === session.request) mergeNotice(session, error.message || '生成预览失败。'); }
    finally { if (request === session.request) { session.previewing = false; mergeControls(session); } }
  }
  async function refreshAfterMerge(session) {
    const message = session.undo ? '客户合并已撤销。' : '历史重复档的关联已合并，完整原始资料已保留。';
    try {
      if (await session.host.refreshState() !== true) throw new Error('主界面仍有待同步的数据');
      if (mergeRoot(session)) { mergeSession = null; session.host.closeModal(); }
      session.host.toast(message);
    } catch (error) { mergeNotice(session, `${message} 主界面刷新未完成：${error.message || '请重试刷新'}。请勿重复提交。`); session.host.toast('操作已保存，主界面刷新未完成，请重试刷新。', 'x'); }
  }
  async function applyMerge(session) {
    if (!mergeRoot(session) || mergeMutationBusy || session.committed || !session.preview || session.preview.blocked) return;
    const preview = session.preview;
    if (preview.expiresAt <= Date.now()) { invalidateMergePreview(session); mergeNotice(session, '预览已过期，请重新生成。'); return; }
    mergeMutationBusy = true; session.committing = true; mergeControls(session); mergeNotice(session, '正在提交，请等待服务回执…');
    try {
      await session.host.flushStateWrites();
      if (!mergeRoot(session)) return;
      if (String(session.host.getStateVersion()) !== preview.version) throw new Error('预览后客户资料已改变，请重新生成预览。');
      const result = await mergeRequest(session.undo ? '/undo' : '/commit', { previewToken: preview.token, confirm: true }, preview.version);
      if (result.ok !== true) throw new Error(result.error || '服务端未确认操作完成，请刷新清单核对。');
      session.committed = true; session.preview = null;
      await refreshAfterMerge(session);
    } catch (error) {
      session.preview = null;
      mergeNotice(session, `${error.message || '提交结果未确认'} 请先刷新清单核对，再重新预览。`);
    } finally { session.committing = false; mergeMutationBusy = false; mergeControls(session); }
  }
  function mount() {
    const h = host(); if (!h) return;
    if (h.state.view === 'tickets' || h.state.view === 'deposits') {
      const kind = h.state.view === 'tickets' ? 'ticket' : 'deposit', actions = view.querySelector('.page-heading .heading-actions');
      if (actions && !actions.querySelector('[data-business-enhance="batch"]')) actions.insertAdjacentHTML('beforeend', `<button class="btn" data-business-enhance="batch" data-kind="${kind}">批量编辑</button>${h.state.settings.businessBatchUndo?.kind === kind ? `<button class="btn subtle" data-business-enhance="undo" data-kind="${kind}">撤销上次批量编辑</button>` : ''}`);
      if (kind === 'ticket') {
        const select = view.querySelector('select[data-business-product-filter]');
        if (select) {
          const listId = 'ticketProductSearchOptions', input = document.createElement('input'), datalist = document.createElement('datalist');
          datalist.id = listId;
          [...select.options].filter(option => option.value).forEach(option => { const item = document.createElement('option'); item.value = option.value; datalist.append(item); });
          input.className = select.className;
          input.dataset.businessProductFilter = '';
          input.setAttribute('list', listId);
          input.setAttribute('aria-label', '股票代码搜索分类');
          input.placeholder = '输入股票代码';
          input.value = select.value;
          select.replaceWith(input);
          input.after(datalist);
          input.addEventListener('input', () => { clearTimeout(input._filterTimer); input._filterTimer = setTimeout(() => input.dispatchEvent(new Event('change', { bubbles: true })), 160); });
        }
      }
    }
    if (h.state.view === 'quality') {
      const actions = view.querySelector('.page-heading .heading-actions');
      if (actions && !actions.querySelector('[data-business-enhance="merge"]')) actions.insertAdjacentHTML('beforeend', '<button class="btn" data-business-enhance="merge">合并历史重复客户</button><button class="btn subtle" data-business-enhance="undo-merge">查看合并与撤销</button>');
    }
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-business-enhance]'); if (button) { const action = button.dataset.businessEnhance; if (action === 'batch') openBatchSelector(button.dataset.kind); else if (action === 'undo') undoBatch(button.dataset.kind); else if (action === 'merge') void openMergeWizard(); else if (action === 'undo-merge') void openMergeWizard(true); return; }
    const enhanced = event.target.closest('[data-be-action]'); if (!enhanced || enhanced.disabled) return; const action = enhanced.dataset.beAction; if (action === 'batch-preview-business') previewBatch(enhanced.dataset.kind); else if (action === 'batch-apply-business') applyBatch(enhanced.dataset.kind);
    else if (mergeSession && enhanced.closest('#customerMergeDialog') === mergeSession.root) {
      if (action === 'merge-preview') void previewMerge(mergeSession);
      else if (action === 'merge-confirm') void applyMerge(mergeSession);
      else if (action === 'merge-reload') void loadMergeCatalog(mergeSession);
      else if (action === 'merge-refresh-state' && mergeSession.committed && !mergeSession.committing) void refreshAfterMerge(mergeSession);
    }
  });
  let queued = false;
  const refresh = () => {
    if (queued) return;
    queued = true;
    const run = () => {
      queued = false;
      const currentView = host()?.state?.view;
      if (mergeSession && currentView !== mergeSession.view) mergeSession = null;
      if (!['tickets', 'deposits', 'quality'].includes(currentView)) return;
      mount();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else queueMicrotask(run);
  };
  new MutationObserver(refresh).observe(view, { childList: true }); refresh();
  window.ZhikeBusinessEnhancements = Object.freeze({ businessSignature, openMergeWizard });
})();
