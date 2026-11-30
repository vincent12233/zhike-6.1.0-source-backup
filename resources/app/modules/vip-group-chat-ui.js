(() => {
  let currentPhone = '', currentGroup = '';
  function render(root, { heading, btn, esc }) {
    if (root.querySelector('[data-vip-chat-page]')) return;
    root.innerHTML = heading('VIP 群聊采集','选择 VIP 群组后，自动保存群聊并同步会员到客户中心。',btn('返回 VIP 管理','back','return-vip')) +
      `<div class="vip-chat-page" data-vip-chat-page>
        <section class="panel"><h2>采集账号</h2><div class="vip-chat-controls">
        <label>VIP 采集账号<select data-vip-account></select></label>
        <form data-vip-add><label>新账号号码<input name="phone" type="tel" required placeholder="含国家码，如 +91…" autocomplete="off"></label>
        <button class="btn">添加账号</button></form></div>
        <div data-vip-login></div></section>
        <section class="panel" data-vip-settings hidden><h2>采集范围</h2>
        <p>勾选后会采集群聊并同步群成员。按号码匹配已有客户，新成员自动建档，同群成员的 VIP 编号使用采集到的群名。</p>
        <form data-vip-target><label>群组标识<input name="jid" required placeholder="…@g.us" autocomplete="off"></label><button class="btn">添加此群</button></form>
        <div data-vip-groups></div></section><section class="panel" data-vip-history hidden></section>
        <div class="vip-chat-controls"><p role="status" aria-live="polite" data-vip-feedback>正在读取采集设置…</p><button type="button" class="btn small" data-vip-retry hidden>重新读取</button></div></div>`;
    const page=root.querySelector('[data-vip-chat-page]');
    const find=selector=>page.querySelector(selector);
    const account=find('[data-vip-account]'), login=find('[data-vip-login]');
    const groups=find('[data-vip-groups]'), history=find('[data-vip-history]'), feedback=find('[data-vip-feedback]');
    const retry=find('[data-vip-retry]');
    let generation=0, saving=false, timer, failures=0;
    function paint(node,html) {
      if (node.vipHtml===html) return;
      node.innerHTML=html;
      node.vipHtml=html;
    }
    function show(data) {
      const {accounts,phone,status}=data;
      paint(account,'<option value="">请选择账号</option>'+accounts.map(n=>`<option value="${esc(n)}">+${esc(n)}</option>`).join(''));
      account.value=phone;
      paint(login,phone ? `<div class="vip-chat-controls"><span role="status">${esc(status.message)}</span>
        <button class="btn" type="button" data-vip-action="${status.active?'pause':'start'}">${status.active?'暂停采集':'扫码登录'}</button></div>
        ${window.ZhikeCollectionOverview?.statusLine(status,'VIP 群组') || ''}
        ${status.qr ? `<img width="200" height="200" src="${esc(status.qr)}" alt="VIP 群聊独立设备登录二维码">` : ''}` : '');
      find('[data-vip-settings]').hidden=!phone;
      paint(groups,data.groups.map(g=>{
        const sync=status.memberSync?.[g.jid];
        const summary=sync?.error || (sync ? `已同步 ${sync.created+sync.linked+sync.existing} 位 · 新建 ${sync.created} 位 · 待核实 ${sync.pending} 位 · 跳过 ${sync.skipped} 位` : '等待成员同步');
        return `<div class="vip-chat-row"><label><input type="checkbox" data-jid="${esc(g.jid)}" ${g.selected?'checked':''}>
        ${esc(g.title || g.jid)}</label>${g.selected?'<small>'+esc(summary)+'</small>':''}<button class="btn small" type="button" data-history="${esc(g.jid)}">查看记录（${Number(g.total)}）</button></div>`;}).join('') || '<p>暂无群组。扫码后可从设备返回的群组中选择。</p>');
      history.hidden=!currentGroup;
      if(currentGroup) {
        const name=data.groups.find(g=>g.jid===currentGroup)?.title || currentGroup;
        paint(history,`<h2>${esc(name)} · 最近 50 条消息</h2>`+(data.messages.map(m=>
          `<article><small>${esc(new Date(m.sent_at*1000).toLocaleString())} · ${m.from_me?'我':esc(m.sender || '群成员')}</small><p>${esc(m.body)}</p></article>`).join('') || '<p>这个群还没有已采集的消息。</p>'));
      }
    }
    async function load(body) {
      const turn=++generation;
      clearTimeout(timer);
      try {
        const params=new URLSearchParams({phone:currentPhone,jid:currentGroup});
        const response=await fetch('/api/vip/group-chat?'+params,{method:body?'POST':'GET',cache:'no-store',
          signal:AbortSignal.timeout(15000),...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
        const data=await response.json();
        if(!page.isConnected || generation!==turn) return;
        if(!response.ok) throw Error(data.error || '读取 VIP 采集状态失败');
        if(body?.action==='add') {currentPhone=data.phone;currentGroup='';find('[data-vip-add]').reset();}
        if(body?.action==='select') find('[data-vip-target]').reset();
        if(!currentPhone && data.accounts.length) {currentPhone=data.accounts[0];return load();}
        show(data);
        failures=0;
        retry.hidden=true;
        feedback.textContent='';
      } catch(error) {
        if(page.isConnected && generation===turn){
          failures++;
          retry.hidden=false;
          feedback.textContent=body?'操作结果待确认，请重新读取当前状态。':(error.message || '无法读取采集状态');
        }
      } finally {
        if(page.isConnected && turn===generation) timer=setTimeout(()=>{if(page.isConnected) void load();},Math.min(60000,4000*2**Math.min(failures,4)));
      }
    }
    async function save(body) {
      if(saving) return;
      saving=true;
      page.inert=true;
      page.setAttribute('aria-busy','true');
      feedback.textContent='正在提交…';
      try {await load(body);} finally {saving=false;page.inert=false;page.setAttribute('aria-busy','false');}
    }
    retry.onclick=()=>{if(!saving){feedback.textContent='正在重新读取…';void load();}};
    account.onchange=()=>{currentPhone=account.value;currentGroup='';paint(login,'');paint(groups,'');history.hidden=true;void load();};
    page.onsubmit=event=>{
      event.preventDefault();
      const form=event.target;
      if(form.matches('[data-vip-add]')) void save({action:'add',phone:form.elements.phone.value.trim()});
      if(form.matches('[data-vip-target]')) void save({action:'select',phone:currentPhone,jid:form.elements.jid.value.trim(),selected:true});
    };
    page.onchange=event=>{
      if(event.target.matches('[data-jid]')) {
        const checkbox=event.target, selected=checkbox.checked;
        checkbox.checked=!selected;
        void save({action:'select',phone:currentPhone,jid:checkbox.dataset.jid,selected});
      }
    };
    page.onclick=event=>{
      const link=event.target.closest('[data-history],[data-vip-action]');
      if(!link) return;
      if(link.dataset.history) {currentGroup=link.dataset.history;void load();}
      else void save({action:link.dataset.vipAction,phone:currentPhone});
    };
    void load();
  }
  window.ZhikeVipCollection={render};
})();
