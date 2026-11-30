(() => {
  'use strict';
  const root = document.querySelector('#viewContainer');
  if (!root) return;
  let lastSuccess = '';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  function mount() {
    if (!root.querySelector('h1')?.textContent.includes('数据治理') || root.querySelector('#chatRetentionPanel')) return;
    const panel = document.createElement('section');
    panel.id = 'chatRetentionPanel';
    panel.className = 'panel v4-panel';
    panel.innerHTML = `<div class="panel-heading"><h2 class="panel-title">聊天原文保留</h2><span class="panel-note">默认长期保留，不自动删除</span></div>
      <p>仅预览所选日期之前的普通私聊。当前流程只清空全部消息均已到期的会话正文和译文，保留客户、群关系与业务记录。请先暂停采集并停用目标账号。</p>
      <div class="v4-actions"><label>普通 WS 账号 <select data-retention-account><option value="">请选择账号</option></select></label>
      <label>截止日期（不含当天） <input type="date" data-retention-before></label>
      <button class="btn" data-retention-action="preview">只读预览</button><button class="btn" data-retention-action="next" disabled>下一页</button></div>
      <p data-retention-copies>备份、导出、用户下载、WhatsApp/WebView 缓存及磁盘历史字节不在本次清理范围；本流程不承诺物理擦除。</p>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>选择</th><th>会话</th><th>到期／保留消息</th><th>可清理范围或阻止原因</th></tr></thead>
      <tbody data-retention-rows><tr><td colspan="4">默认保留。选择账号和截止日期后可只读预览。</td></tr></tbody></table></div>
      <button class="btn danger" data-retention-action="request" disabled>申请清理所选范围（每次最多 50 个会话）</button>
      <div data-retention-confirm-area hidden><p data-retention-confirm-summary></p>
        <label><input type="checkbox" data-retention-ack>我已了解：仅清空当前资料库内容，备份、外部副本及业务记录保留。</label>
        <label>输入“清理当前资料库聊天原文” <input data-retention-phrase autocomplete="off"></label>
        <button class="btn danger" data-retention-action="confirm" disabled>确认清理所选正文</button>
      </div><div class="notice-line" data-retention-notice role="status" aria-live="polite"></div>`;
    root.appendChild(panel);
    const find = selector => panel.querySelector(selector);
    let generation = 0, preview = null, pending = null, controller = null, committing = false;
    const notice = text => { find('[data-retention-notice]').textContent = text; };
    if (lastSuccess) notice(lastSuccess);
    const selectedIds = () => [...panel.querySelectorAll('[data-retention-select]:checked')].map(input => input.value);
    const invalidate = clearPreview => {
      generation++;
      controller?.abort();
      pending = null;
      find('[data-retention-confirm-area]').hidden = true;
      find('[data-retention-ack]').checked = false;
      find('[data-retention-phrase]').value = '';
      find('[data-retention-action="confirm"]').disabled = true;
      if (clearPreview) {
        preview = null;
        find('[data-retention-rows]').innerHTML = '<tr><td colspan="4">范围已变化，请重新预览。</td></tr>';
        find('[data-retention-action="next"]').disabled = true;
      }
      find('[data-retention-action="request"]').disabled = !preview || !selectedIds().length;
    };
    const send = async (url, body, version, signal) => {
      const response = await fetch(url, { cache:'no-store', signal, ...(body && { method:'POST',
        headers:{ 'Content-Type':'application/json', 'X-State-Version':version }, body:JSON.stringify(body) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作失败，请重新预览。');
      return result;
    };
    const render = value => {
      preview = value;
      find('[data-retention-rows]').innerHTML = value.rows.map(row => `<tr>
        <td><input type="checkbox" data-retention-select value="${escape(row.conversationId)}" aria-label="选择会话 ${escape(row.title || row.conversationId)}" ${row.eligible ? '' : 'disabled'}></td>
        <td>${escape(row.title || row.conversationId)}<small>${escape(row.conversationId)}</small></td>
        <td>${row.expiredMessages}／${row.retainedMessages}</td><td>${row.eligible ? '仅当前库原文、译文和预览；消息标识及业务记录保留' : escape(row.blockers.join(' '))}</td></tr>`).join('') || '<tr><td colspan="4">此范围没有待清理消息。</td></tr>';
      find('[data-retention-copies]').textContent = value.retainedCopies.join(' ') + ' 本机已知副本目录：' + value.externalCopies.map(item => `${item.directory}：${item.files === null ? '无法核验' : item.files + ' 个文件'}`).join('；');
      find('[data-retention-action="next"]').disabled = !value.hasMore;
      find('[data-retention-action="request"]').disabled = true;
    };
    panel.addEventListener('change', event => {
      if (committing) return;
      if (event.target.matches('[data-retention-account],[data-retention-before]')) { invalidate(true); notice('范围已变化，请重新预览。'); }
      else if (event.target.matches('[data-retention-select]')) invalidate(false);
      else if (event.target.matches('[data-retention-ack]')) find('[data-retention-action="confirm"]').disabled = !pending || !event.target.checked || find('[data-retention-phrase]').value !== pending.confirmationText;
    });
    panel.addEventListener('input', event => {
      if (committing) return;
      if (event.target.matches('[data-retention-phrase]')) find('[data-retention-action="confirm"]').disabled = !pending || !find('[data-retention-ack]').checked || event.target.value !== pending.confirmationText;
    });
    panel.addEventListener('click', async event => {
      const button = event.target.closest('[data-retention-action]');
      if (!button || button.disabled || committing) return;
      const action = button.dataset.retentionAction;
      const selected = selectedIds(), previous = preview, confirmation = pending;
      if (action === 'preview' || action === 'next') invalidate(true);
      const run = ++generation;
      controller?.abort();
      controller = new AbortController();
      const owned = () => panel.isConnected && generation === run;
      button.disabled = true;
      let controls = [];
      if (action === 'confirm') {
        committing = true;
        controls = [...panel.querySelectorAll('button,input,select')].map(element => ({ element, disabled:element.disabled }));
        for (const { element } of controls) element.disabled = true;
        notice('正在提交本次清理，请等待结果；请勿关闭此页面。');
      }
      try {
        if (action === 'preview' || action === 'next') {
          const accountId = find('[data-retention-account]').value, date = find('[data-retention-before]').value;
          if (!accountId || !date) throw new Error('请选择账号和截止日期；未选择时继续长期保留。');
          const before = new Date(date + 'T00:00:00').toISOString();
          const value = await send('/api/ws/chat-retention/preview?' + new URLSearchParams({ accountId, before, after:action === 'next' ? previous?.nextCursor || '' : '' }), null, null, controller.signal);
          if (!owned()) return;
          render(value);
          notice(value.hasMore ? '只读预览完成。本页最多 200 个会话，可继续下一页。' : '只读预览完成，尚未清理任何内容。');
        } else if (action === 'request') {
          if (!previous || !selected.length) throw new Error('请先预览并选择可清理会话。');
          const value = await send('/api/ws/chat-retention/request', { accountId:previous.accountId, before:previous.before, after:previous.after,
            previewFingerprint:previous.fingerprint, conversationIds:selected }, previous.version, controller.signal);
          if (!owned()) return;
          pending = { ...value, version:previous.version };
          find('[data-retention-confirm-area]').hidden = false;
          find('[data-retention-confirm-summary]').textContent = `将清空 ${value.conversationIds.length} 个会话的 ${value.messageCount} 条已保留正文与译文。申请有效 15 分钟，尚未删除。`;
          notice('请再次核对范围、外部副本说明并输入确认文案。');
        } else if (action === 'confirm') {
          if (!confirmation) throw new Error('请重新申请清理。');
          const value = await send('/api/ws/chat-retention/confirm', { requestId:confirmation.requestId, confirmationToken:confirmation.confirmationToken,
            conversationIds:confirmation.conversationIds, confirmationText:find('[data-retention-phrase]').value,
            acknowledgeExternalCopies:find('[data-retention-ack]').checked }, confirmation.version, controller.signal);
          // Refreshing shared CRM state remounts this panel. Retain only the
          // completed operation's non-content summary, never its token.
          lastSuccess = `上次清理结果：账号 ${value.accountId}，截止 ${value.before}，已清空当前资料库 ${value.clearedMessages} 条正文与译文。客户及业务历史保留；备份和外部副本未清理。请重新预览。`;
          if (!owned()) return;
          invalidate(true);
          notice(lastSuccess);
          if (window.__zhikeRegistryHost?.refreshState) window.__zhikeRegistryHost.refreshState().catch(() => {});
        }
      } catch (error) {
        if (owned() && error.name !== 'AbortError') {
          notice(error.message || '操作失败，请重新预览。');
          if (action === 'request' || action === 'confirm') { pending = null; find('[data-retention-confirm-area]').hidden = true; }
        }
      } finally {
        if (action === 'confirm') {
          committing = false;
          for (const { element, disabled } of controls) element.disabled = disabled;
          find('[data-retention-action="confirm"]').disabled = true;
          find('[data-retention-action="request"]').disabled = !preview || !selectedIds().length;
          find('[data-retention-action="next"]').disabled = !preview?.hasMore;
        }
        if (panel.isConnected) {
          find('[data-retention-action="preview"]').disabled = false;
          if (owned() && action === 'request') button.disabled = !preview || !selectedIds().length;
        }
      }
    });
    send('/api/ws/accounts').then(result => {
      if (!panel.isConnected) return;
      for (const account of result.accounts || []) if (account.purpose === 'ordinary') {
        const option = document.createElement('option'); option.value = account.id;
        option.textContent = `${account.displayName || account.id}（${account.enabled ? '已启用，清理前需停用' : '已停用'}）`;
        find('[data-retention-account]').appendChild(option);
      }
    }).catch(error => { if (panel.isConnected) notice(error.message); });
  }
  new MutationObserver(mount).observe(root, { childList:true });
  mount();
})();
