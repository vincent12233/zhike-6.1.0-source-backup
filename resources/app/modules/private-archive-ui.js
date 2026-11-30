(() => {
  const path='/api/qa/private-archive';
  let selected='';
  class PrivateArchivePanel extends HTMLElement {
    connectedCallback(){
      this.innerHTML='<section class="ws-workspace-card zk-surface"><h3>全部私聊历史归档</h3><label>隔离测试会话 <select></select></label> <button class="btn small" data-act="start">继续归档</button> <button class="btn small" data-act="new">新测试号扫码</button> <button class="btn small" data-act="stop">停止</button> <button class="btn small" data-act="refresh">刷新</button><p role="status"></p><img hidden width="224" height="224" alt="隔离测试号配对二维码"><details><summary>逐会话入库明细</summary><table class="data-table"><thead><tr><th>会话</th><th>已入库</th><th>最早消息（本地时间）</th><th>历史覆盖</th></tr></thead><tbody></tbody></table></details></section>';
      this.querySelector('select').onchange=e=>{selected=e.target.value;this.update();};
      this.onclick=e=>{
        const act=e.target.closest('[data-act]')?.dataset.act;
        if(!act || this.busy)return;
        if(act==='new' && !window.confirm('使用新的隔离测试号扫码，并将全部私聊历史保存到本机 S5 归档？'))return;
        this.update(act);
      };
      this.update();
    }
    disconnectedCallback(){clearTimeout(this.timer);}
    async update(action='refresh'){
      clearTimeout(this.timer);
      if(this.busy || !this.isConnected)return;
      this.busy=true;
      try{
        const read=action==='refresh';
        const res=await fetch(path+(read?'?id='+encodeURIComponent(selected):''),read?{cache:'no-store'}:{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:action==='new'?'start':action,id:action==='new'?'':selected})});
        const data=await res.json();
        if(!this.isConnected)return;
        if(!res.ok)throw Error(data.error||'归档操作失败');
        const selector=this.querySelector('select');
        selector.replaceChildren(...data.sessions.map(s=>new Option(s.label,s.id)));
        selected=data.id||'';selector.value=selected;
        this.querySelector('[data-act="start"]').disabled=!selected||!!data.active;
        this.querySelector('[data-act="new"]').disabled=!!data.active;
        this.querySelector('[data-act="stop"]').disabled=!data.active||data.active!==selected;
        this.querySelector('[role=status]').textContent=[data.notice,data.phase,data.chats.length+' 个会话',data.saved+' 条入库'].filter(Boolean).join(' · ');
        const qr=this.querySelector('img');qr.hidden=!data.qr;
        if(data.qr)qr.src=data.qr;else qr.removeAttribute('src');
        const rows=data.chats.map(c=>{
          const tr=document.createElement('tr');
          for(const value of [c.chat,c.saved,c.oldestUTC?new Date(c.oldestUTC).toLocaleString():'—',c.coverage])tr.insertCell().textContent=value;
          return tr;
        });
        this.querySelector('tbody').replaceChildren(...rows);
        if(data.active)this.timer=setTimeout(()=>this.update(),3000);
      }catch(error){if(this.isConnected)this.querySelector('[role=status]').textContent=error.message;}
      finally{this.busy=false;}
    }
  }
  customElements.define('zhike-private-archive',PrivateArchivePanel);
})();
