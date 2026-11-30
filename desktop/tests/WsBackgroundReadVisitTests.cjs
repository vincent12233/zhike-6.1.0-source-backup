'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const host = readFileSync(join(__dirname, '../src/Zhike.Desktop/Views/LegacyUiHostPage.BackgroundRead.cs'), 'utf8');
const source = host.match(/OrdinaryReadRowOperation = """\s*([\s\S]*?)\s*""";/)[1];
const peer = '12025550101@c.us';
function setup() {
  let clicks = 0;
  const attrs = new Map([['data-chat-id',peer], ['data-unread-count','0']]);
  const nodes = [], cells = [];
  const parentElement = { closest: () => null, clientHeight:100, scrollHeight:180, scrollTop:0 };
  const row = { getAttribute: name => attrs.get(name) ?? null, getClientRects: () => [{}],
    parentElement, matches: () => false, closest: () => null, querySelector: () => null,
    querySelectorAll: selector => selector.includes('cell-frame-container') ? cells : nodes, click: () => { clicks++; } };
  const rows = [row], pane = { querySelectorAll: () => rows, contains: el => el === parentElement };
  const window = { __zhikeWsCollectorRole:'background', __zhikeWsCollectorPurpose:'ordinary', __zhikeWsCaptureSession:'active' };
  window.top = window;
  const document = { querySelectorAll: () => [pane], visibilityState:'visible' };
  const perform = vm.runInNewContext('('+source+')', { window, document, location:{ origin:'https://web.whatsapp.com' },
    getComputedStyle: () => ({overflowY:'auto'}) });
  return { attrs, rows, nodes, cells, window, document, parentElement, invoke:(mode='open') => perform(peer, mode, 'active'), clicks:() => clicks };
}

test('background opens only an explicitly read direct row and rechecks after opening', () => {
  const t = setup();
  assert.equal(t.invoke(), true);
  t.attrs.set('data-unread-count','1');
  assert.equal(t.invoke('verify'), false);
  assert.equal(t.invoke(), false);
  t.attrs.delete('data-unread-count');
  assert.equal(t.invoke(), false);
  t.attrs.set('data-unread','false');
  t.nodes.push({getAttribute: name => name === 'aria-label' ? '2 unread messages' : null});
  assert.equal(t.invoke(), false);
  assert.equal(t.clicks(), 1);
});
test('foreground, group, ambiguous identity, hidden document and expired session never open a row', () => {
  for (const change of [t=>{t.window.__zhikeWsCollectorRole='foreground';}, t=>{t.window.__zhikeWsCollectorPurpose='group-monitor';},
    t=>{t.window.__zhikeWsCaptureSession='other';}, t=>{t.document.visibilityState='hidden';},
    t=>t.attrs.set('data-id','123456@g.us'), t=>t.rows.push(t.rows[0])]) {
    const t = setup();
    change(t);
    assert.equal(t.invoke(),false);
    assert.equal(t.clicks(),0);
  }
});
test('an explicitly read wrapper opens its unique chat cell; conflicting, nested or ambiguous cells never open', () => {
  const t = setup();
  const inner = new Map();
  let opened = 0;
  const cell = { getAttribute:k=>inner.get(k) ?? null, matches:()=>false,
    closest:()=>null, parentElement:{closest:()=>t.rows[0]}, getClientRects:()=>[{}], click:()=>opened++ };
  t.cells.push(cell);
  assert.equal(t.invoke(),true);
  assert.equal(opened,1);
  assert.equal(t.clicks(),0);
  for (const [k,v] of [['data-unread','true'],['data-chat-id','12025550999@c.us'],['data-chat-type','group']]) {
    inner.set(k,v);
    assert.equal(t.invoke(),false);
    inner.clear();
  }
  t.nodes.push({getAttribute:k=>k==='aria-label'?'Unread messages: 3':null});
  assert.equal(t.invoke(),false);
  t.nodes.length=0;
  cell.parentElement.closest=()=>({});
  assert.equal(t.invoke(),false);
  cell.parentElement.closest=()=>t.rows[0];
  t.cells.push(cell);
  assert.equal(t.invoke(),false);
  assert.equal(opened,1);
  assert.equal(t.clicks(),0);
});

test('advance pages through the list without opening a chat', () => {
  const t = setup();
  assert.equal(t.invoke('advance'),true);
  assert.equal(t.parentElement.scrollTop,80);
  assert.equal(t.invoke('advance'),true);
  assert.equal(t.parentElement.scrollTop,0);
  assert.equal(t.clicks(),0);
});

test('a contact JID and an explicit zero label authorize only the same read row', () => {
  const t = setup();
  t.attrs.delete('data-chat-id');
  t.attrs.delete('data-unread-count');
  t.attrs.set('data-contact-id',peer);
  t.attrs.set('aria-label','0 条未读消息');
  assert.equal(t.invoke('verify'),true);
  t.attrs.set('data-jid','12025550202@c.us');
  assert.equal(t.invoke('verify'),false);
  t.attrs.delete('data-jid');
  t.attrs.set('data-unread','true');
  assert.equal(t.invoke('verify'),false);
  t.attrs.delete('data-unread');
  t.attrs.set('aria-label','');
  assert.equal(t.invoke('verify'),false);
  t.attrs.set('aria-label','0 条未读消息');
  t.attrs.set('data-contact-id','row-local');
  assert.equal(t.invoke('verify'),false);
  assert.equal(t.clicks(),0);
});

test('paging only moves the verified read conversation in the background viewer', () => {
  const t = setup();
  const history = { clientHeight:100, scrollHeight:500, scrollTop:200 };
  const main = { querySelector:() => ({parentElement:history}), contains:el => el === history };
  t.document.querySelector = () => main;
  const guard = {row:t.rows[0], main, valid:true};
  t.window.__zhikeVisibleIncrementalGuard = guard;
  assert.equal(t.invoke('earlier'),true);
  assert.equal(history.scrollTop,135);
  for (const change of [() => {guard.valid=false;}, () => {guard.valid=true; guard.row={};},
    () => {guard.row=t.rows[0]; t.attrs.delete('data-unread-count');},
    () => t.attrs.set('data-unread-count','1'),
    () => {t.attrs.set('data-unread-count','0'); t.window.__zhikeWsCollectorRole='foreground';}]) {
    change();
    assert.equal(t.invoke('earlier'),false);
    assert.equal(history.scrollTop,135);
  }
  assert.equal(t.clicks(),0);
});

test('message keys identify the same private peer and reject conflicting rows', () => {
  const t = setup();
  t.attrs.set('data-id', 'false_12025550101@s.whatsapp.net_0123456789ABCDEF');
  assert.equal(t.invoke(),true);
  t.attrs.set('data-id', 'false_12025550202@s.whatsapp.net_0123456789ABCDEF');
  assert.equal(t.invoke(),false);
  assert.equal(t.clicks(),1);
});

test('list position can be read and restored without clicking rows', () => {
  const t = setup();
  t.invoke('advance');
  assert.equal(t.invoke('position'),80);
  assert.equal(t.invoke('restore'),true);
  assert.equal(t.invoke('position'),0);
  assert.equal(t.clicks(),0);
});
