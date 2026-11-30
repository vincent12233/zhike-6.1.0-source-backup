(() => {
  const phases = {idle:'尚无运行会话',connecting:'连接中',qr:'等待扫码',online:'已连接',reconnecting:'重连中',stopped:'已停止',paused:'已暂停'};
  const kinds = {saved:'已处理可用记录',skipped:'保护规则已跳过',waiting:'尚无可入库记录',failed:'保存失败'};
  const matches = {matched:'已匹配客户',unmatched:'未找到对应客户',conflict:'客户身份冲突',unverified:'未确认匹配'};
  const esc = value => String(value ?? '').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const time = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN',{hour12:false}) : '本次运行暂无记录';
  function statusLine(status,source='普通 WS') {
    const saved = {'普通 WS':'最近新增私聊','专用 WS':'最近保存群目录','VIP 群组':'最近新增群聊'}[source] || '最近写入';
    const row = source==='普通 WS' && status?.webSnapshot;
    const catalog = row ? '<p class="panel-note">最近网页目录回执 '+esc(time(row.receivedAt))+
      ' · 标识行 '+esc(row.rowCount)+' · 核实已读 '+esc(row.verifiedRead)+
      (row.catalogOnly?' · 仅核验目录':' · 匹配客户 '+esc(row.matched)+' · 更新档案 '+esc(row.updated))+'</p>' : '';
    return '<p class="panel-note">后台设备 · '+esc(phases[status?.phase] || '尚无运行状态')+
      '　最近收包 '+esc(time(status?.receivedAt))+'　'+saved+' '+esc(time(status?.savedAt))+'</p>'+catalog;
  }
  function reasons(row) {
    return [row.detail,row.skipReason==='unread' && '未读',row.skipReason==='unknown' && '已读状态不明',
      row.skipReason==='protected' && '当前设备的已读或身份校验未通过',
      row.deviceEnd && '手机报告没有更早记录',row.identityIssue && '设备标识与号码待核对',row.state==='failed' && '本地保存失败',
      row.request==='failed' && '更早历史请求失败',matches[row.match],row.unsupported && '含无法解析的消息'].filter(Boolean).join(' · ');
  }
  const profileFields = {age:'年龄', occupation:'职业', city:'所在城市', investment_years:'投资年限',investor:'是否为股民',preferred_name:'称呼',gender:'性别',work_context:'工作情况',
    holdings:'持仓',investment_habits:'投资习惯',investment_preferences:'投资偏好',family_context:'家庭情况',life_interests:'生活兴趣',future_plans:'未来计划'};
  function filingEntry(row) {
    const name = row.customerName || ('客户 ' + row.customerId);
    const value = row.field==='investor' && typeof row.appliedValue==='boolean' ? (row.appliedValue?'是':'否') : row.appliedValue;
    const question = row.questionMessageId ? '<div>助理提问 · '+esc(row.questionText || '原文不可用')+'</div>' : '';
    return '<li><strong>'+esc(name)+'</strong> · '+esc(profileFields[row.field] || row.field)+'：'+esc(value ?? '原值不可用')+
      '<blockquote>'+question+(question?'客户回答 · ':'')+esc(row.excerpt || '此来信的原文摘录不可用')+'</blockquote>'+
      '<small>'+esc(row.importTimestamp?'导入来信 · '+row.importTimestamp:'依据来信 · '+time(row.sentAt))+' · 本机消息编号 '+esc(row.messageId)+'</small></li>';
  }
  function filingMetrics(report, stored) {
    const metrics = [['已入库消息',report?.messages ?? stored?.messages],['已匹配客户',report?.matchedCustomers],
      ['实际补档客户',report?.filledCustomers],['已补字段',report?.filledFields]];
    const cards = metrics.map(([label,value])=>'<div><span>'+label+'</span><strong>'+
      (Number.isSafeInteger(value) ? value : '—')+'</strong></div>').join('');
    return '<div class="ws-workspace-metrics ordinary-filing-metrics">'+cards+'</div>'+
      (report?'<p class="panel-note">共 '+esc(report.conversations)+' 个私聊，消息含收发双方。客户按人数统计，同一客户的同一字段只计一次。</p>':'');
  }
  function filingDetails(report) {
    const entries = report?.entries || [];
    let detail;
    if (!report) detail='<p>尚未取得当前账号的补档统计。</p>';
    else if (!entries.length) detail='<p>当前没有可追溯到客户来信的补档记录。</p>';
    else {
      detail='<ul class="ordinary-filing-list">'+entries.slice(0,8).map(filingEntry).join('')+'</ul>';
      if (entries.length>8) detail+='<details data-collection-fold="filing-more"><summary>其余 '+(entries.length-8)+
        ' 条补档记录</summary><ul class="ordinary-filing-list">'+entries.slice(8).map(filingEntry).join('')+'</ul></details>';
    }
    return '<h3>客户补档明细</h3>'+detail;
  }
  function allAccountResults(result) {
    const {accounts,totals} = result;
    const groups = accounts.map(({accountId,name,report}) => {
      if (accounts.length === 1) return '<h3>'+esc(name)+'</h3>'+filingDetails(report);
      return '<details data-collection-fold="account-'+esc(accountId)+'"><summary>'+esc(name)+' · '+esc(report.messages)+' 条消息</summary>'+
        filingMetrics(report)+filingDetails(report)+'</details>';
    }).join('');
    return filingMetrics(totals)+(groups || '<p>暂无已入库的普通 WS 私聊消息。</p>');
  }
  function ordinarySummary(link) {
    const rows = Array.isArray(link.coverage) ? link.coverage : [];
    const pending = rows.filter(row => row.match === 'unmatched' || row.match === 'conflict');
    const online = link.phase === 'online';
    const stored = link.stored;
    const total = Number.isSafeInteger(stored?.messages) && Number.isSafeInteger(stored?.conversations)
      ? '<p>累计保存 <strong>'+stored.messages+'</strong> 条消息，来自 <strong>'+stored.conversations+'</strong> 个私聊。</p>' : '';
    const advice = online ? '<p>后台设备已连接，可以继续接收手机同步的已读私聊，无需为此再次扫码。</p>' : '';
    const review = pending.length ? '<details data-collection-fold="matches"><summary>待核对客户匹配（'+pending.length+' 条回执）</summary><ul>'+
      pending.map(row=>'<li>'+esc(row.label)+' · '+esc(matches[row.match])+'</li>').join('')+'</ul></details>' : '';
    return '<div class="ws-card-heading"><strong>私聊采集与客户补档</strong><span class="ws-status-badge">后台设备 · '+esc(phases[link.phase] || '状态未取得')+'</span></div>'+
      filingMetrics(link.filing,stored)+filingDetails(link.filing)+(link.filing?'':total)+advice+(link.receivedAt?'<p class="panel-note">最近收包 '+esc(time(link.receivedAt))+'</p>':'')+review;
  }
  function coverage(rows) {
    if (!rows?.length) return '<p class="panel-note">本次后台运行尚无逐会话回执。</p>';
    return '<details data-ordinary-coverage><summary>逐会话回执（'+rows.length+'）</summary><p>每行显示最近一次处理结果。最早时间取自本次运行已入库的记录。仅凭该时间，完整历史起点仍待核实。设备回执与最早消息的核对结果见「历史起点核验」。</p><ol>'+
      rows.map(row=>'<li><strong>'+esc(row.label)+'</strong> · '+esc(kinds[row.state] || '待核实')+
        (row.state==='saved'?' · 新增 '+Number(row.added)+' 条 · 重复 '+Number(row.duplicate)+' 条':'')+
        (row.oldest?' · 最早记录 '+esc(time(row.oldest)):'')+
        (row.request==='requested'?' · 已请求更早历史':'')+' '+esc(reasons(row))+'</li>').join('')+'</ol></details>';
  }
  function boundaries(rows) {
    if (!rows?.length) return '';
    const items = rows.map(row => {
      const verdict = row.historyStartConfirmed ? '手机已确认起点' :
        row.historySyncCompleted ? '已收结束回执，等待最早消息对齐' : '等待会话结束回执';
      const parts = [row.label, verdict, row.oldest && '最早已存 '+time(row.oldest), row.historyEofReceiptId];
      return '<li>'+parts.filter(Boolean).map(esc).join(' · ')+'</li>';
    });
    return '<details data-collection-fold="boundaries"><summary>已保存的历史起点核验（'+rows.length+'）</summary><ul>'+items.join('')+'</ul></details>';
  }
  function mount(panel) {
    if (!panel) return;
    const count=panel.querySelector('[data-collection-count]'), results=panel.querySelector('[data-collection-results]');
    const customers=panel.querySelector('[data-review-customers]');
    let generation=0;
    async function refresh() {
      const turn=++generation;
      count.textContent='读取中…';
      try {
        const response=await fetch('/api/collection-overview',{cache:'no-store',signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw Error();
        const {accounts}=await response.json();
        if (!panel.isConnected || generation!==turn) return;
        const needsAttention = a => a.phase==='stopped' || a.phase==='reconnecting';
        const total=accounts.reduce((n,a)=>n+a.issues.length+Number(needsAttention(a)),0);
        if (customers) customers.hidden=!accounts.some(a=>a.issues.some(row=>row.match==='unmatched' || row.match==='conflict'));
        count.textContent=accounts.length+' 个账号 · '+total+' 项待核对';
        if (panel.hasAttribute('data-home-accounts')) {
          results.innerHTML=accounts.map(a=>'<li><span>'+esc(a.name)+'<small>'+esc(a.source)+'</small></span><strong data-phase="'+esc(a.phase)+'">'+esc(phases[a.phase] || '状态待确认')+'</strong></li>').join('') || '<li>尚无已配置的采集账号</li>';
          return;
        }
        results.innerHTML=accounts.map(a=>'<section><strong>'+esc(a.source)+' · '+esc(a.name)+'</strong>'+statusLine(a,a.source)+
          (a.message?'<p>'+esc(a.message)+'</p>':'')+
          (a.issues.length?'<ul>'+a.issues.map(row=>'<li>'+esc(row.label)+' · '+esc(reasons(row))+'</li>').join('')+'</ul>':'')+'</section>').join('') || '<p>尚无已配置的采集账号。</p>';
      } catch {
        if (!panel.isConnected || generation!==turn) return;
        count.textContent='读取失败，请重试'; results.textContent='';
        if (customers) customers.hidden=true;
      }
    }
    if (customers) customers.onclick=()=>document.querySelector('.nav-item[data-view="customers"]')?.click();
    panel.querySelector('[data-collection-refresh]').onclick=refresh;
    void refresh();
  }
  function openChatImport(call, refresh) {
    if (document.querySelector('dialog.ordinary-import')) return;
    const dialog=document.createElement('dialog');
    dialog.className='ordinary-import';
    dialog.setAttribute('aria-labelledby','ordinaryImportTitle');
    dialog.innerHTML='<h2 id="ordinaryImportTitle">导入聊天记录补档</h2><label>WhatsApp 私聊导出文件（TXT，最多 2 MB）<input type="file" accept=".txt,text/plain"></label>'+
      '<label>客户完整国际号码<input type="tel" autocomplete="off" placeholder="+ 国家码和号码"></label>'+
      '<label>文件中哪位是客户<select disabled><option>请先选择文件</option></select></label>'+
      '<section data-preview></section><p role="status" aria-live="polite"></p><footer><button class="btn" data-close>关闭</button> '+
      '<button class="btn primary" data-submit disabled>预览补档</button></footer>';
    const file=dialog.querySelector('[type=file]'),phone=dialog.querySelector('[type=tel]'),peer=dialog.querySelector('select');
    const output=dialog.querySelector('[data-preview]'),status=dialog.querySelector('[role=status]'),submit=dialog.querySelector('[data-submit]');
    let text='',token='',generation=0,loadId=0;
    function reset() {
      generation++;
      token='';output.replaceChildren();status.textContent='';submit.textContent='预览补档';
      submit.disabled=!text || !peer.value || !phone.value.trim();
    }
    phone.oninput=peer.onchange=reset;
    file.onchange=async()=>{
      text='';peer.disabled=true;peer.replaceChildren();reset();
      const turn=++loadId, item=file.files[0];
      if (!item) return;
      try {
        if (item.size>2*1024*1024) throw Error('文件超过 2 MB。');
        const data=await item.text();
        const result=await call({action:'speakers',text:data});
        if (turn!==loadId || !dialog.open) return;
        text=data;peer.add(new Option('请选择客户发言人',''));
        for (const name of result.speakers) peer.add(new Option(name,name));
        peer.disabled=false;status.textContent='识别到 '+result.messages+' 条记录。';
      } catch(error) { if(turn===loadId) status.textContent=error.message; }
    };
    submit.onclick=async()=>{
      const apply=Boolean(token),turn=generation;
      file.disabled=phone.disabled=peer.disabled=submit.disabled=true;
      try {
        const result=await call({action:apply?'apply':'preview',text,phone:phone.value,peer:peer.value,token});
        if(apply) refresh();
        if(!dialog.open || generation!==turn) return;
        if (apply) {
          output.replaceChildren();
          status.textContent='已为 '+result.customerName+' 处理 '+result.messages+' 条记录，新增 '+result.added+' 条消息，实际补入 '+result.filled+' 个字段。';
          submit.hidden=true;
          return;
        }
        token=result.token;
        output.innerHTML='<h3>'+esc(result.customerName)+'</h3>'+(result.fields.length?'<ul>'+result.fields.map(f=>
          '<li>'+esc(f.label)+'：<strong>'+esc(f.value)+'</strong><blockquote>'+esc(f.evidence)+'</blockquote></li>').join('')+'</ul>':'<p>没有可补入的空字段。</p>');
        status.textContent='请核对客户及原句，确认后将保存 '+result.messages+' 条私聊记录。';
        submit.textContent='确认导入并补档';
      } catch(error) {reset();status.textContent=error.message;}
      finally { if(!submit.hidden) file.disabled=phone.disabled=peer.disabled=submit.disabled=false; }
    };
    dialog.querySelector('[data-close]').onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{text='';dialog.remove();},{once:true});
    document.body.append(dialog);
    dialog.showModal();
  }
  window.ZhikeCollectionOverview={statusLine,filingEntry,ordinarySummary,allAccountResults,coverage,boundaries,mount,openChatImport};
})();
