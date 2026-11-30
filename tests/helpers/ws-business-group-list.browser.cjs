'use strict';

const assert = require('node:assert/strict');

async function verifyBusinessGroupList(page, installDiscoveryFixture) {
  // The Business bar recorded on the other development line uses data-tab,
  // label-like IDs for built-ins and an overflow that can live in a portal.
  const chatTitle = name => '<span dir="auto" title="' + name + '">' + name + '</span>';
  const row = (name, attrs = '', content = '') => '<div role="row" ' + attrs + '>' + chatTitle(name) + content + '</div>';
  const lastMessage = (remote, child = '') => '<div data-testid="last-msg" data-id="false_' + remote + '_MSG1_15550000001@lid">' + child + '</div>';
  const groups = [
    row('Row envelope', 'data-id="true_12030000001@g.us_MSG1"'),
    row('Frame envelope', '', lastMessage('12030000002@g.us', 'private preview body')),
    row('Name only'),
    row('Direct conflict', 'data-jid="15550000002@c.us"', lastMessage('12030000003@g.us')),
    row('Two different peers', 'data-group-id="12030000004"', lastMessage('12030000005@g.us')),
    row('Quoted only', '', '<blockquote>' + lastMessage('12030000006@g.us') + '</blockquote>'),
    row('Nested content', '', '<div data-testid="last-msg"><span data-id="false_12030000007@g.us_MSG2">quoted preview text</span></div>'),
  ].join('');
  const allRows = Array.from({ length: 14 }, (_, i) => {
    if (i === 6) return row('Frame envelope', 'id="approved-row"', lastMessage('12030000002@g.us'));
    if (i === 7) return row('Frame envelope', 'id="same-name-private"', lastMessage('15550000003@c.us'));
    return row('Private ' + i);
  }).join('');
  const html = '<aside id="side" style="width:380px"><input aria-label="Search or start a new chat">' +
    '<div class="filters"><button data-tab="3" id="all-filter" aria-selected="true">All</button>' +
    '<button data-tab="3" aria-selected="false">Unread 2</button>' +
    '<button data-tab="3" data-testid="chat_list_filter_button_pill_label_item_4" aria-selected="false">Groups</button>' +
    '<button data-tab="3" id="additional-filters" aria-pressed="false">⌄</button></div>' +
    '<div id="pane-side">' + allRows + '</div></aside>';
  async function mount(variant) {
    await installDiscoveryFixture(html);
    await page.evaluate(({ groups, variant }) => {
      window.businessClicks = [];
      const bar = document.querySelector('.filters');
      const list = document.querySelector('#pane-side');
      const all = bar.querySelector('#all-filter');
      const more = bar.querySelector('#additional-filters');
      const search = document.querySelector('#side input');
      const originalRows = list.innerHTML;
      const initialSearch = search.getAttribute('aria-label');
      document.querySelector('#pane-side').addEventListener('click', () => window.businessClicks.push('chat'));
      bar.querySelector('[data-testid]').onclick = () => window.businessClicks.push('custom');
      more.onclick = () => {
        const existing = document.querySelector('#business-filter-menu');
        if (existing) { existing.remove(); return; }
        window.businessClicks.push('more');
        const menu = document.createElement('div');
        menu.setAttribute('role', 'menu');
        menu.id = 'business-filter-menu';
        if (variant === 'foreign') list.firstElementChild.setAttribute('aria-owns', menu.id);
        const rect = more.getBoundingClientRect();
        menu.style.cssText = 'position:fixed;width:170px;background:white;z-index:4';
        menu.style.left = Math.max(0, rect.right - 155) + 'px';
        menu.style.top = rect.bottom + 3 + 'px';
        menu.innerHTML = '<button data-testid="chat_list_filter_button_pill_label_item_4"><i class="label-swatch">●</i>Groups</button>' +
          '<button><svg width="16" height="16" aria-hidden="true"><path d="M2 7C2 2 7 2 8 5C9 2 14 2 14 7L8 14Z"/></svg>Favourites</button>' +
          '<button><svg width="16" height="16" aria-hidden="true"><path d="M1 14Q1 9 6 9Q11 9 11 14ZM7 4A2 2 0 1 0 3 4"/></svg>Groups</button>';
        menu.firstElementChild.onclick = () => window.businessClicks.push('custom');
        menu.lastElementChild.onclick = () => {
          window.businessClicks.push('groups');
          menu.remove();
          all.setAttribute('aria-selected', 'false');
          const active = document.createElement('button');
          active.id = 'pill-label-filter-2';
          active.setAttribute('data-tab', '3');
          active.setAttribute('aria-selected', 'true');
          active.textContent = 'Groups';
          bar.insertBefore(active, all.nextSibling);
          search.setAttribute('aria-label', 'Search group chats');
          list.innerHTML = groups;
        };
        document.body.append(menu);
      };
      all.onclick = () => {
        window.businessClicks.push('all');
        document.querySelector('#pill-label-filter-2')?.remove();
        all.setAttribute('aria-selected', 'true');
        search.setAttribute('aria-label', initialSearch);
        list.innerHTML = originalRows;
      };
    }, { groups, variant });
  }
  async function find() {
    const handle = await page.waitForFunction(token => {
      const result = window.__zhikeWsDiscoverGroupFilter(token);
      return result.switchPending ? false : result;
    }, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { polling: 110, timeout: 11000 });
    try { return await handle.jsonValue(); } finally { await handle.dispose(); }
  }
  await mount('portal');
  const result = await find();
  assert.equal(result.supported, true, 'The Business Groups overflow must work with no open conversation');
  const expected = ['12030000001@g.us', '12030000002@g.us'];
  assert.deepEqual(result.groupConversations.map(group => group.groupJid).sort(), expected);
  assert.ok(result.unverifiedGroupNames.includes('Name only'));
  await page.waitForFunction(() => window.businessClicks.at(-1) === 'all', null, { timeout: 6500 });
  const evidence = await page.evaluate(() => ({
    clicks: window.businessClicks,
    packets: window.catalogPackets.filter(p => p.groupFilterToken),
    restored: document.querySelectorAll('#pane-side [role=row]').length
  }));
  assert.deepEqual(evidence.clicks, ['more', 'groups', 'all']);
  assert.equal(evidence.restored, 14);
  assert.deepEqual([...new Set(evidence.packets.flatMap(p => p.conversations.map(row => row.conversationKey)))].sort(), expected);
  assert.doesNotMatch(JSON.stringify(evidence.packets), /preview body|quoted preview|1555000000|MSG1|Private |Name only/);
  // Resume a persisted target after the scan has restored All. The only
  // peer on this row is the remote in its own primary last-message frame.
  await page.evaluate(() => {
    document.querySelector('#approved-row').addEventListener('click', event => {
      event.currentTarget.setAttribute('aria-selected', 'true');
      document.body.insertAdjacentHTML('beforeend', '<section id="main"><header data-chat-type="group">Frame envelope</header>' +
        '<div class="message-in" data-id="false_12030000002@g.us_MSG2">Synthetic message</div></section>');
    });
    document.querySelector('#same-name-private').addEventListener('click', () => window.businessClicks.push('private'));
    window.__zhikeWsConfigureGroupMonitor({ profileId: 'saved-profile', enabled: true, targets: [
      { targetId: 'saved-target', groupJid: '12030000002@g.us', enabled: true, targetGrantEpoch: 1 }
    ] });
    window.__zhikeWsGroupMonitorStart();
  });
  await page.waitForFunction(() => window.__zhikeWsGroupMonitorTick().targets.some(target =>
    target.targetId === 'saved-target' && target.coverage === 'no-readable-members'), null, { timeout: 6500 });
  assert.deepEqual(await page.evaluate(() => window.businessClicks), ['more', 'groups', 'all', 'chat'],
    'Monitoring opens only the saved group on the dedicated collector, having checked its exact peer before and after opening');
  assert.equal(await page.evaluate(() => window.catalogPackets.some(packet => packet.groupEvents?.length)), false,
    'An identified group with no participant roster or explicit system event does not generate membership evidence');
  await mount('foreign');
  const refused = await find();
  assert.equal(refused.supported, false, 'A popup owned by a chat row must not be used as a filter');
  assert.deepEqual(await page.evaluate(() => window.businessClicks), ['more']);
}

module.exports = { verifyBusinessGroupList };
