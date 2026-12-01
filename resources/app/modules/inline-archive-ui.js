(() => {
  const api='/api/ws/account-archive';
  let selected='', preferred='';
  const repairs=new Map();
  const el=(tag,text)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;return node;};
  function button(text,action,id){
    const node=el('button',text);node.type='button';node.className='btn small';node.dataset.archiveAction=action;node.dataset.account=id;return node;
  }
  class InlineArchive extends HTMLElement {
    connectedCallback(){
      if(this.querySelector('[data-detail]')){void this.update();return;}
      this.innerHTML='<section class="ws-workspace-card zk-surface"><h3>账号级私聊采集</h3><p>账号授权后自动补采历史、接收新消息，并按私聊问答补齐已有客户的空字段。</p><p role="status"></p><table class="data-table"><thead><tr><th>普通 WS 账号</th><th>状态</th><th>会话 / 消息</th><th>已补字段</th><th>操作</th></tr></thead><tbody></tbody></table><section data-repair-panel hidden aria-label="采集账号配对"><p data-repair-status role="status"></p><button type="button" class="btn small" data-archive-action="repair">重新扫码</button><button type="button" class="btn small primary" data-archive-action="confirm-repair" hidden>确认重新扫码</button><button type="button" class="btn small" data-archive-action="cancel-repair" hidden>取消</button><div><img hidden width="320" height="320" alt="使用此账号的 WhatsApp 扫码"></div></section><div data-detail></div></section>';
      this.onclick=event=>{
        const b=event.target.closest('button[data-archive-action]');
        if(!b || !this.contains(b) || this.commandPending)return;
        const action=b.dataset.archiveAction;
        if(action==='view' && selected!==b.dataset.account && repairs.get(selected)?.stage==='confirm')repairs.delete(selected);
        selected=b.dataset.account;
        if(action==='repair' || action==='cancel-repair' || action==='confirm-repair'){
          if(this.account?.id!==selected || !this.account.bound)return;
          const stage=repairs.get(selected)?.stage;
          if(stage==='sending')return;
          if(action==='confirm-repair'){
            if(stage!=='confirm')return;
            repairs.set(selected,{stage:'sending'});
            this.drawRepair(this.account);
            void this.update({action:'repair',accountId:selected,consent:true});
          }else{
            if(action==='repair')repairs.set(selected,{stage:'confirm'});
            else repairs.delete(selected);
            this.drawRepair(this.account);
          }
          return;
        }
        if(b.dataset.archiveAction==='view'){preferred='';void this.update();return;}
        if(b.dataset.archiveAction==='enable' && !window.confirm('授权此账号在本机自动采集全部私聊，并依据私聊问答补齐已匹配客户的空字段？已开启生产 AI 时，匹配客户的文字将交给配置的模型服务商。下次启动将自动续采。'))return;
        void this.update({action:b.dataset.archiveAction,accountId:selected,archiveId:preferred,consent:true});
      };
      this.onchange=event=>{if(event.target.matches('[data-archive-choice]'))preferred=event.target.value;};
      void this.update();
    }
    disconnectedCallback(){clearTimeout(this.timer);}
    async update(command){
      if(!this.isConnected || this.commandPending)return;
      const request=this.request={};
      this.commandPending=Boolean(command);
      if(command)for(const control of this.querySelectorAll('button[data-archive-action]'))control.disabled=true;
      clearTimeout(this.timer);
      try{
        const res=await fetch(api+(command?'':'?accountId='+encodeURIComponent(selected)),command?
          {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(command)}:{cache:'no-store'});
        const data=await res.json();
        if(!res.ok)throw Error(data.error||data.message||'读取采集状态失败');
        if(command?.action==='repair')repairs.set(command.accountId,{stage:'waiting',since:Date.now()});
        if(!this.isConnected || this.request!==request)return;
        const snapshot=JSON.stringify(data);
        if(this.last!==snapshot || this.lastSelected!==selected || command){
          this.show(data);
          this.last=snapshot;
          this.lastSelected=selected;
        }
        this.drawRepair(this.account);
        this.querySelector('[role=status]').textContent=data.accounts.length?'':'请先添加一个普通 WS 账号。';
      }catch(error){
        if(command?.action==='repair')repairs.set(command.accountId,{stage:'error',message:error.message});
        if(this.isConnected && this.request===request){
          if(command?.action==='repair')this.drawRepair(this.account);
          else this.querySelector('[role=status]').textContent=error.message;
          if(!command){
            this.last=null;
            this.drawRepair(null);
            for(const row of this.querySelectorAll('tbody tr'))row.cells[1].textContent='状态暂不可用';
            this.querySelector('[data-detail]').replaceChildren(el('p','暂时无法读取当前连接状态，正在重试。'));
          }
        }
      }finally{
        if(this.request===request){
          this.commandPending=false;
          if(this.isConnected){
            if(command)for(const control of this.querySelectorAll('button[data-archive-action]'))control.disabled=false;
            this.timer=setTimeout(()=>this.update(),2500);
          }
        }
      }
    }
    drawRepair(account){
      const panel=this.querySelector('[data-repair-panel]');
      panel.hidden=!account || !(account.bound || account.qr);
      if(!account){panel.querySelector('img').removeAttribute('src');return;}
      const flow=repairs.get(account.id);
      const stage=flow?.stage;
      const confirming=stage==='confirm';
      for(const control of panel.querySelectorAll('button')){
        control.dataset.account=account.id;
        control.hidden=control.dataset.archiveAction==='repair' ? !account.bound || confirming || stage==='sending' : !confirming;
      }
      const label='“'+account.name+'”';
      let message='';
      if(confirming)message='为'+label+'重新扫码？确认后将暂停该账号的采集。请使用原 WhatsApp 账号扫码，已有归档会保留。';
      else if(stage==='sending')message='正在为'+label+'申请新二维码…';
      else if(stage==='error')message=flow.message;
      else if(account.qr)message='请用'+label+'在 WhatsApp 的「已关联设备」中扫描下方二维码。';
      else if(stage==='waiting'){
        if(account.runtimePhase==='online'){
          message=label+'已连接。';repairs.delete(account.id);
        }else if(['stopped','relink','unresponsive','reconnecting','rejected'].includes(account.runtimePhase)){
          message=account.reason||account.phase;
        }else message=Date.now()-flow.since>=45000?'暂未收到二维码，可以重新扫码。':'请求已提交，正在等待 WhatsApp 返回二维码…';
      }
      const status=panel.querySelector('[data-repair-status]');
      if(status.textContent!==message)status.textContent=message;
      const qr=panel.querySelector('img');
      const image=stage==='sending'?'':account.qr;
      qr.hidden=!image;
      if(image && qr.getAttribute('src')!==image)qr.src=image;
      else if(!image && qr.hasAttribute('src'))qr.removeAttribute('src');
    }
    show({accounts,archives}){
      const body=this.querySelector('tbody');
      body.replaceChildren();
      const account=accounts.find(a=>a.id===selected)||accounts[0];
      this.account=account;
      if(account && selected!==account.id){selected=account.id;preferred='';}
      for(const a of accounts){
        const tr=el('tr');
        for(const text of [a.name,a.phase,a.chats+' / '+a.saved,String(a.filing.filled??0)])tr.append(el('td',text));
        const actions=el('td');actions.append(button('查看', 'view',a.id));
        if(a.enabled)actions.append(button('停止自动采集','stop',a.id));
        else if(a.id===selected)actions.append(button('授权自动采集','enable',a.id));
        tr.append(actions);body.append(tr);
      }
      const detail=this.querySelector('[data-detail]');
      const open=detail.querySelector('details')?.open;
      detail.replaceChildren();
      if(!account)return;
      detail.append(el('h4',account.name));
      const displayTime=value=>value?new Date(value).toLocaleString():'暂无记录';
      detail.append(el('p','后台采集状态：'+account.phase+' · 最近进程心跳：'+displayTime(account.heartbeat)));
      detail.append(el('p','最近收到历史批次：'+displayTime(account.lastBatchAt)+' · 最近收到私聊增量：'+displayTime(account.lastMessageAt)));
      if(account.reason)detail.append(el('p','上次结束原因：'+account.reason));
      if(!account.enabled && archives.length && !account.saved){
        const label=el('label','关联设备 '),select=el('select');
        select.dataset.archiveChoice='';select.add(new Option('新设备扫码',''));
        for(const a of archives)select.add(new Option(a.label,a.id));
        select.value=preferred;label.append(select);detail.append(label);
      }
      const f=account.filing;
      if(f.error)detail.append(el('p',f.error));
      else if(f.matched!==undefined)detail.append(el('p','已补字段 '+f.filled+' · 未匹配或身份冲突 '+f.unmatched+' · 已有值或已锁定 '+f.protected));
      if(f.recent?.length){
        const history=el('div');history.append(el('h4','最近自动补齐'));
        const labels={age:'年龄',city:'所在城市',occupation:'职业',investor:'是否投资者',investment_years:'投资年数',preferred_name:'称呼',gender:'性别',work_context:'工作情况',holdings:'持仓',investment_habits:'投资习惯',investment_preferences:'投资偏好',family_context:'家庭状况',life_interests:'生活兴趣',future_plans:'未来规划'};
        for(const item of f.recent){
          const v=JSON.parse(item.value);
          const entry=el('div');entry.append(el('strong',(item.name||'客户')+' · '+(labels[item.field]||item.field)+' · '+(v===true?'是':v===false?'否':v)));
          entry.append(el('p',item.evidence));history.append(entry);
        }
        detail.append(history);
      }
      const list=el('details');list.open=!!open;list.append(el('summary','逐会话采集结果'));
      const table=el('table');table.className='data-table';
      const header=el('tr');for(const h of ['私聊','已入库','最早消息（本地时间）','历史覆盖'])header.append(el('th',h));
      table.append(header);
      for(const chat of account.details||[]){
        const tr=el('tr');for(const s of [chat.chat,String(chat.saved),chat.oldestUTC?new Date(chat.oldestUTC).toLocaleString():'—',chat.coverage])tr.append(el('td',s));table.append(tr);
      }
      list.append(table);detail.append(list);
    }
  }
  const providerApi=api+'/provider';
  let modelState={},runtimeNote='',counts=null,nextTimer,working=false;
  async function provider(action,body={}){
    const response=await fetch(providerApi,action?{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action,...body})}:{cache:'no-store'});
    if(!response.ok)throw Error('模型服务状态暂不可用');
    return response.json();
  }
  function redraw(){
    document.querySelectorAll('zhike-archive-ai,zhike-archive-status').forEach(node=>node.draw());
  }
  async function consume(){
    if(working)return;
    working=true;
    let delay=12000;
    try{
      modelState=await provider();
      runtimeNote='';
      if(modelState.enabled){
        const bridge=window.zhikeAI;
        const ready=await bridge?.status?.();
        if(!ready?.configured || !bridge?.request)runtimeNote='等待在 AI 设置中配置服务商';
        else{
          const job=await provider('claim');
          if(job.token){
            modelState.processing=true;redraw();
            let output;
            try{
              const prompt=window.ZhikeWsCore.buildArchiveProfilePrompt(job.turns);
              const result=await bridge.request({assistantMode:'operations',analysisDepth:'standard',input:prompt,
                context:{feature:'account-archive-profile'}});
              output=result.text;
            }finally{
              await provider('finish',{token:job.token,output,failed:!output});
            }
            modelState=await provider();
            delay=2000;
          }
        }
      }
    }catch{runtimeNote='模型服务暂不可用，采集继续';}
    finally{
      working=false;redraw();clearTimeout(nextTimer);nextTimer=setTimeout(consume,delay);
    }
  }
  class ArchiveAi extends HTMLElement{
    connectedCallback(){this.className='ws-workspace-card zk-surface';this.draw();}
    draw(){
      this.replaceChildren(el('h3','账号级私聊 · 生产 AI'));
      const label=modelState.enabled===undefined?'正在读取状态':modelState.enabled?(runtimeNote||modelState.notice||(modelState.processing?'正在分析':'已开启，等待已匹配私聊')):'未开启';
      this.append(el('p',label));
      if(modelState.enabled!==undefined){
        this.append(el('p','已完成 '+modelState.batches+' 批 · 达到重试上限 '+modelState.failed+' 项'));
        const toggle=el('button',modelState.enabled?'关闭生产 AI':'开启生产 AI');toggle.className='btn small';
        toggle.onclick=async()=>{
          const enabled=!modelState.enabled;
          if(enabled && !window.confirm('允许当前模型服务商处理已授权且已匹配客户的私聊，并按现有资费计费？'))return;
          toggle.disabled=true;
          try{modelState=await provider('consent',{enabled});runtimeNote='';clearTimeout(nextTimer);void consume();}
          catch{runtimeNote='保存生产 AI 授权失败';}
          this.draw();
        };
        this.append(toggle);
      }
    }
  }
  class ArchiveStatus extends HTMLElement{
    connectedCallback(){this.refresh();}
    disconnectedCallback(){clearTimeout(this.timer);}
    draw(){this.textContent=counts===null?'正在读取采集状态':counts+' 个后台账号在线';}
    async refresh(){
      try{const response=await fetch(api,{cache:'no-store'});
        if(!response.ok)throw Error();
        counts=(await response.json()).accounts.filter(a=>a.runtimePhase==='online').length;this.draw();
      }catch{counts=null;this.textContent='采集状态暂不可用';}
      if(this.isConnected)this.timer=setTimeout(()=>this.refresh(),10000);
    }
  }
  customElements.define('zhike-archive-ai',ArchiveAi);
  customElements.define('zhike-archive-status',ArchiveStatus);
  window.addEventListener('DOMContentLoaded',()=>{nextTimer=setTimeout(consume,2000);},{once:true});
  customElements.define('zhike-inline-archive',InlineArchive);
})();