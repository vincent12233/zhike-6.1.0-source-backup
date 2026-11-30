'use strict';

const {randomUUID}=require('node:crypto');
const {normalizePhone}=require('./ws-crm-sync-core.js');

const {defaultOption}=require('./business-rule-core.js');

const {isGroup}=require('./vip-group-chat-store.cjs');
const groupName=value=>typeof value==='string' && value.trim() ? value.slice(0,200) : '';
const numberOf=c=>String(c.vipNumber || c.vipId || c.vipCode || (typeof c.vip==='string'?c.vip:'') || '');
const locked=c=>c.vipNumberOrigin==='manual' || (c.manualLockedFields || []).includes('vipNumber');
const sameSource=(a,b)=>a?.account===b.account && a?.jid===b.jid;

function upgradeSavedVipNumber(customer) {
  if(customer.deleted || locked(customer) || customer.vipNumberSource || !/^VIP-\d{6,}$/.test(customer.vipNumber)) return false;
  const source=Array.isArray(customer.vipGroupSources) && customer.vipGroupSources.find(s=>
    s && /^[1-9]\d{5,14}$/.test(s.account) && isGroup(s.jid) && groupName(s.title));
  if(!source) return false;
  customer.legacyVipNumber ??= customer.vipNumber;
  customer.vipNumberSource={account:source.account,jid:source.jid};
  customer.vipNumber=groupName(source.title);
  return true;
}

function applyVipRoster(state, {account, jid, title, members, now}, blocked) {
  const byPhone=new Map(), changed=[];
  const receipt={created:0,linked:0,existing:0,pending:0,skipped:0};
  const name=groupName(title);
  for(const customer of state.customers) {
    const key=normalizePhone(customer.phone || customer.rawPhone);
    if(key){
      const rows=byPhone.get(key) || [];
      rows.push(customer);
      byPhone.set(key,rows);
    }
  }
  for(const member of members) {
    const full=/^([1-9]\d{5,14})@s\.whatsapp\.net$/.exec(member.id)?.[1];
    if(!full){receipt.pending++;continue;}
    if(full===account){receipt.skipped++;continue;}
    const key=normalizePhone(full), candidates=byPhone.get(key) || [];
    if(candidates.length>1){receipt.pending++;continue;}
    let customer=candidates[0];
    const raw=String(customer?.rawPhone || '').replace(/[\s().-]/g,'').replace(/^00/,'+');
    if(raw.startsWith('+') && raw!=='+'+full){receipt.pending++;continue;}
    if(customer?.deleted || blocked(key,customer?.id || '')){receipt.skipped++;continue;}
    const prior=customer && numberOf(customer);
    if (!prior && customer && (locked(customer) || customer.vipGroupSources?.length)) {receipt.skipped++;continue;}
    if(!name){receipt.pending++;continue;}
    if(!customer){
      customer={id:'VIP-WS-'+randomUUID(),name:member.name || '+'+full,phone:key,rawPhone:'+'+full,
        registered:now.slice(0,10),createdAt:now,phase:defaultOption(state.settings,'phases','新客户'),
        status:defaultOption(state.settings,'statuses','已进群'),assistant:defaultOption(state.settings,'assistants','未分配'),
        autoRegistered:true,autoRegistrationSource:'vip-group-chat',deleted:false};
      state.customers.push(customer);
      byPhone.set(key,[customer]);
      receipt.created++;
    } else if(prior) receipt.existing++;
    else receipt.linked++;
    const sources=Array.isArray(customer.vipGroupSources)?customer.vipGroupSources:[];
    const known=sources.find(s=>sameSource(s,{account,jid}));
    const oldTitle=known?.title;
    if(prior && !sources.length && !customer.vipNumberSource) customer.vipNumberOrigin='manual';
    if(!known) customer.vipGroupSources=[...sources,{account,jid,title:name,firstSeenAt:now}];
    else known.title=name;
    const upgraded=upgradeSavedVipNumber(customer);
    if(!prior || (!locked(customer) && sameSource(customer.vipNumberSource,{account,jid}) && customer.vipNumber===oldTitle && oldTitle!==name)){
      customer.vipNumberSource={account,jid};
      customer.vipNumber=name;
    } else if(!customer.vipNumber && prior) customer.vipNumber=prior;
    else if(known && oldTitle===name && !upgraded) continue;
    customer.touched=true;
    customer.updatedAt=now;
    changed.push(customer);
  }
  return {changed,receipt};
}
module.exports={applyVipRoster,upgradeSavedVipNumber};
