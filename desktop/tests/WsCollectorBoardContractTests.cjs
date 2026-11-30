'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = p => fs.readFileSync(path.resolve(__dirname, p), 'utf8');
test('ordinary collection stays on its own page and has a separate native surface for each account', () => {
  const ui = read('../../resources/app/modules/ws-workbench.js');
  const open = ui.slice(ui.indexOf('async function collectorAction'),ui.indexOf('async function collectorAction')+5000);
  assert.doesNotMatch(open,/monitorAccount \? 'group-monitor' : 'chat'/);
  const board = read('../src/Zhike.Desktop/Views/LegacyUiHostPage.CollectorBoard.cs');
  assert.match(board,/Grid.SetRow\(tile.Card, index\+\+\)/);
  assert.doesNotMatch(read('../src/Zhike.Desktop/Views/LegacyUiHostPage.xaml'), /<Grid x:Name="CollectorTiles"[^>]*>[\s]*<Grid.ColumnDefinitions>/);
  assert.match(board,/ChangeCollectorMembershipAsync\(id, true\)/);
  assert.match(board,/ChangeCollectorMembershipAsync\(account.Id, false\)/);
  assert.doesNotMatch(board,/ShowAccountAsync|BeginAccountOpen|WsOverlayHost/);
  const capture = read('../src/Zhike.Desktop/Views/LegacyUiHostPage.BackgroundRead.cs');
  assert.doesNotMatch(capture,/SelectedSession\(/);
});

test('saving an ordinary account refreshes tiles without opening any browser in production', () => {
  const host = read('../src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs');
  const branch = host.match(/case "board-account-added"[^:]*:([\s\S]*?)case "/);
  assert.ok(branch);
  assert.match(branch[1], /LoadCollectorBoardAsync/);
  assert.match(branch[1], /return BridgeResponse.Success/);
  assert.doesNotMatch(branch[1], /OpenBoardCollector|AcquireCollector|#if/);
});

test('an ordinary collector stays in its account tile while the board is visible or parked', () => {
  const host = read('../src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs');
  const board = read('../src/Zhike.Desktop/Views/LegacyUiHostPage.CollectorBoard.cs');
  const refresh = board.slice(board.indexOf('private void PresentBoardCollector'),board.indexOf('private async Task StartBoardSessionAsync'));
  assert.match(host,/GetOrCreateCollectorTile\(accountId\)\.Surface/);
  assert.match(refresh,/tile.Status/);
  assert.doesNotMatch(refresh,/Children\.(Add|Remove)|view.Parent/);
  assert.match(board,/CollectorBoard.IsHitTestVisible = false/);
  assert.match(board,/CollectorBoard.IsHitTestVisible = true/);
});
