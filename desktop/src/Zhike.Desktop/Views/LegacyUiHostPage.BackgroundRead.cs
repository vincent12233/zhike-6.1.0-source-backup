using System.Text.Json;
using System.Runtime.CompilerServices;
using Microsoft.UI.Xaml.Controls;
using Zhike.Desktop.Services;

namespace Zhike.Desktop.Views;

public sealed partial class LegacyUiHostPage
{
    private readonly ConditionalWeakTable<WsWebViewSession, Dictionary<string, (string Revision, DateTimeOffset RetryAfter)>> _backgroundReadVisits = new();
    private sealed class ReadListPosition { public int RestoreOffset { get; set; } }
    private readonly ConditionalWeakTable<WsWebViewSession, ReadListPosition> _readListPositions = new();
    private static bool BackgroundReadVisitsEnabled =>
#if STAGE51_ISOLATED_UI
        false;
#elif S5_QA_ISOLATED
        S5QaRuntime.CustomerWorkspaceEnabled && S5QaRuntime.LiveWhatsAppAllowed;
#else
        true;
#endif

    // 此操作只使用独立后台视图。页面代码不能选择账号或发起采集授权。
    private const string OrdinaryReadRowOperation = """
    (key, mode, session, offset = 0) => {
      if (window !== window.top || location.origin !== 'https://web.whatsapp.com' || document.visibilityState !== 'visible' ||
          window.__zhikeWsCollectorRole !== 'background' || window.__zhikeWsCollectorPurpose !== 'ordinary' ||
          window.__zhikeWsCaptureSession !== session) return false;
      const panes = document.querySelectorAll('#pane-side');
      if (panes.length !== 1) return false;
      const pane = panes[0];
      const selector = '[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[data-testid="chat-list-item"]';
      const rows = [...pane.querySelectorAll(selector)].filter(row => !row.parentElement.closest(selector));
      if (['advance', 'position', 'restore'].includes(mode)) {
        for (let el = rows[0]?.parentElement; el && pane.contains(el); el = el.parentElement) {
          if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2 ||
              !/^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) continue;
          if (mode === 'position') return Math.max(0, Math.round(el.scrollTop));
          if (mode === 'restore') { el.scrollTop = offset; return true; }
          const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
          el.scrollTop = atEnd ? 0 : el.scrollTop + Math.max(1, Math.floor(el.clientHeight * 0.8));
          return true;
        }
        return false;
      }
      if (mode === 'closed') return !document.querySelector('#main');
      if (mode === 'close') {
        const main = document.querySelector('#main');
        if (!main) return true;
        const target = main.querySelector('[contenteditable="true"]') || main;
        for (const type of ['keydown', 'keyup'])
          target.dispatchEvent(new KeyboardEvent(type, {key:'Escape', code:'Escape', bubbles:true, cancelable:true}));
        return true;
      }
      const canonical = value => {
        const peer = /^(?:true|false)_(\d+@(?:lid|c\.us|s\.whatsapp\.net))_[a-f0-9]{16,128}$/i.exec(value || '')?.[1];
        return (peer || value || '').replace(/@c\.us$/, '@s.whatsapp.net');
      };
      const direct = /^\d{5,25}@(s\.whatsapp\.net|c\.us|lid)$/;
      if (!direct.test(key)) return false;
      const ids = row => ['data-chat-id','data-jid','data-contact-id','data-id'].map(name => row.getAttribute(name)).filter(Boolean);
      const matches = rows.filter(row => ids(row).some(id => canonical(id) === canonical(key)));
      if (matches.length !== 1) return false;
      const row = matches[0], count = row.getAttribute('data-unread-count'), flag = row.getAttribute('data-unread');
      const badges = [row, ...row.querySelectorAll('[aria-label],[title]')];
      const positiveCount = /(?:\b[1-9]\d*\s*unread messages?\b|[1-9]\d*\s*(?:条未读消息|條未讀訊息)|(?:unread messages?|未读消息|未讀訊息)\s*[:：]\s*[1-9]\d*)/i;
      if (ids(row).some(id => canonical(id) !== canonical(key)) ||
          row.matches('[data-group-id],[data-group-jid],[data-chat-type="group"]') ||
          badges.some(node => ['aria-label','title'].some(name => positiveCount.test(node.getAttribute(name) || ''))) ||
          row.closest('[hidden],[inert],[aria-hidden="true"]') || !row.getClientRects().length ||
          row.querySelector('[data-icon="unread-count"],[data-testid="unread-count"],[data-testid="cell-frame-unread-count"],[data-testid="icon-unread-count"],[data-testid="unread-message-count"]') ||
          (count !== null && count !== '0') || (flag !== null && flag !== 'false') ||
          (count !== '0' && flag !== 'false' && !/^(?:0 unread messages?|0\s*条未读消息)$/i.test(row.getAttribute('aria-label') || ''))) return false;
      // 有些布局在行内的会话单元上处理点击。向外层派发事件不会传给内层。
      const cells = [...row.querySelectorAll('[data-testid="cell-frame-container"],[data-testid="chat-list-item"]')];
      if (cells.length > 1) return false;
      const target = cells[0] || row;
      if (target !== row && (target.parentElement.closest(selector) !== row ||
          target.closest('[hidden],[inert],[aria-hidden="true"]') || !target.getClientRects().length ||
          ids(target).some(id => canonical(id) !== canonical(key)) ||
          target.getAttribute('data-group-id') !== null || target.getAttribute('data-group-jid') !== null ||
          ['group','broadcast','community','newsletter','channel'].includes(target.getAttribute('data-chat-type')) ||
          ![null,'0'].includes(target.getAttribute('data-unread-count')) ||
          ![null,'false'].includes(target.getAttribute('data-unread')))) return false;
      if (mode === 'earlier') {
        const main = document.querySelector('#main');
        const guard = window.__zhikeVisibleIncrementalGuard;
        if (!main || !guard?.valid || guard.row !== row || guard.main !== main) return false;
        const msg = main.querySelector('[data-pre-plain-text]');
        for (let el = msg?.parentElement; el && main.contains(el); el = el.parentElement) {
          if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2 ||
              !/^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) continue;
          el.scrollTop -= Math.max(1, Math.floor(el.clientHeight * 0.65));
          return true;
        }
        return false;
      }
      if (mode === 'open') target.click();
      return mode === 'open' || mode === 'verify';
    }
    """;

    private async Task CollectReadRowAsync(WsWebViewSession session, WebView2 view, WsCaptureProducer producer,
        JsonElement snapshot, int titleOnlyCount, CancellationToken cancellationToken)
    {
        bool Current() => BackgroundReadVisitsEnabled
            && session.Purpose == WsAccountPurpose.Ordinary && ReferenceEquals(view, session.CollectorView)
            && !ReferenceEquals(view, _wsView) && App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
            && IsAllowedWsPopupNavigation(view.CoreWebView2?.Source) && CaptureProducerCurrent(session, view, producer);
        if (!Current() || !snapshot.TryGetProperty("rows", out var rows) || rows.ValueKind != JsonValueKind.Array) return;
        var visits = _backgroundReadVisits.GetOrCreateValue(session);
        var sessionToken = JsonSerializer.Serialize(producer.SessionId);
        string RowOperation(string key, string mode, int offset = 0) =>
            $"({OrdinaryReadRowOperation})({JsonSerializer.Serialize(key)},'{mode}',{sessionToken},{offset})";
        var listPosition = _readListPositions.GetOrCreateValue(session);
        if (listPosition.RestoreOffset > 0 && rows.GetArrayLength() > 0)
        {
            var offset = listPosition.RestoreOffset;
            listPosition.RestoreOffset = 0;
            if (await ExecuteCollectorScriptAsync(session, RowOperation("", "restore", offset), cancellationToken) == "true")
                return; // 下个心跳重新读取恢复后可见的行。
        }
        int readRows = 0, unread = 0;
        bool triedOpening = false;
        foreach (var row in rows.EnumerateArray().OrderBy(row =>
            visits.TryGetValue(StringValue(row, "conversationKey"), out var prior) ? prior.RetryAfter : DateTimeOffset.MinValue))
        {
            var key = StringValue(row, "conversationKey");
            var revision = StringValue(row, "revision");
            if (!IsVisibleDirectJid(key) || revision.Length == 0 || !row.TryGetProperty("webRow", out var observed)) continue;
            var state = StringValue(observed, "state");
            if (state == "unread") unread++;
            if (state != "read") continue;
            readRows++;
            if (visits.TryGetValue(key, out var visit) && visit.Revision == revision
                && DateTimeOffset.UtcNow < visit.RetryAfter) continue;
            visits[key] = (revision, DateTimeOffset.UtcNow.AddMinutes(1));
            if (!Current()) return;
            var listTop = await ExecuteCollectorScriptAsync(session, RowOperation("", "position"), cancellationToken);
            if (!Current()) return;
            triedOpening = true;
            if (await ExecuteCollectorScriptAsync(session, RowOperation(key, "open"), cancellationToken) != "true") continue;
            void Report(string status) => SetReadVisitStatus(session, view, producer, status);
            Report("已请求打开私聊，正在核对聊天窗口");
            try
            {
                var reader = BuildWsVisibleCaptureScript(session.AccountId);
                var guardToken = JsonSerializer.Serialize(Guid.NewGuid().ToString("N"));
                var accumulator = new WsVisibleCaptureAccumulator();
                var idleFrames = 0;
                var partialReason = "未取得更早一页";
                for (var attempt = 0; attempt < 120 && Current(); attempt++)
                {
                    await Task.Delay(350, cancellationToken);
                    if (!Current()) return;
                    // 在同一页面任务中复核当前行和已打开面板，避免把上一条聊天的正文记到下一位客户。
                    var budget = JsonSerializer.Serialize(new { remainingMessages=accumulator.RemainingMessages, remainingBytes=accumulator.RemainingBytes, knownMessageIds=accumulator.MessageIds });
                    var read = $"({reader})({JsonSerializer.Serialize(key)},false,false,true,{guardToken},{(accumulator.Count == 0 ? "true" : "false")},{budget})";
                    var raw = await ExecuteCollectorScriptAsync(session, $"({RowOperation(key, "verify")}) ? {read} : null", cancellationToken);
                    var body = ParseWebViewJsonResult(raw);
                    if (!Current()) return;
                    if (body.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) { Report("已跳过 · 无法再次确认会话仍为已读"); return; }
                    if (!GetBool(body, "supported") || !SameVisibleDirectJid(key, StringValue(body, "conversationKey"))
                        || !body.TryGetProperty("messages", out var messages) || messages.ValueKind != JsonValueKind.Array)
                    {
                        if (accumulator.Count != 0 || attempt >= 5) { Report("已跳过 · 未能核实打开的聊天窗口"); return; }
                        continue;
                    }
                    bool grew;
                    try { grew = accumulator.Observe(body); }
                    catch (InvalidDataException) { Report("已跳过 · 消息校验未通过"); return; }
                    idleFrames = grew ? 0 : idleFrames + 1;
                    if (accumulator.Count == 0) { if (attempt >= 5) { Report("已核对私聊 · 尚未读到可采集正文"); return; } continue; }
                    Report($"已打开私聊 · 本次已读取 {accumulator.Count} 条消息");
                    if (accumulator.CapacityReached) partialReason = "达到本批容量";
                    if (!accumulator.CapacityReached && idleFrames < 6 && attempt < 119 &&
                        await ExecuteCollectorScriptAsync(session, RowOperation(key, "earlier"), cancellationToken) == "true") continue;
                    if (attempt >= 119) partialReason = "达到本次翻页上限";
                    var verify = $"({reader})({JsonSerializer.Serialize(key)},false,true,true,{guardToken})";
                    var checkedState = ParseWebViewJsonResult(await ExecuteCollectorScriptAsync(session, $"({RowOperation(key, "verify")}) ? {verify} : null", cancellationToken));
                    if (!Current()) return;
                    if (checkedState.ValueKind != JsonValueKind.Object || !GetBool(checkedState,"supported"))
                    { Report("已跳过 · 保存前未能再次核实聊天"); return; }
                    var queued = await QueueVisibleWsCaptureAsync(Guid.NewGuid().ToString("N"), session.AccountId, key, accumulator.Snapshot(session.AccountId,key),
                        producer, Current, cancellationToken);
                    Report("已读取正文 · 尚未确认保存");
                    if (Current() && queued.Ok && queued.Data is { } result)
                    {
                        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                        deadline.CancelAfter(TimeSpan.FromSeconds(5));
                        try { await FlushWsQueueAsync(deadline.Token, waitForTurn:true); }
                        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { }
                        if (Current() && producer.LastReadReceiptId == StringValue(result, "packetId"))
                        {
                            visits[key] = (revision, DateTimeOffset.UtcNow.AddHours(1));
                            Report($"已收到保存回执 · 本批 {accumulator.Count} 条消息");
                            PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId = session.AccountId,
                                collectorOnly = true, collectorState = "running", detail = $"后台分页已保存 {accumulator.Count} 条私聊消息。{partialReason}，历史起点待核实。" }));
                        }
                    }
                    break;
                }
            }
            finally
            {
                // 回到独立后台的列表，避免本轮结束后客户的新消息仍因聊天敞开而变为已读。
                // 只复用当前宿主自己的导航，不操作前台或另一个账号的视图。
                if (ReferenceEquals(view, session.CollectorView) && !ReferenceEquals(view, _wsView)
                    && _wsCaptureProducers.GetValueOrDefault(view) == producer
                    && IsAllowedWsPopupNavigation(view.CoreWebView2?.Source))
                {
                    // 优先通过网页的关闭聊天快捷键退回列表，保留当前连接及滚动位置。
                    await ExecuteCollectorScriptAsync(session, RowOperation(key, "close"), CancellationToken.None);
                    await Task.Delay(150);
                    if (ReferenceEquals(view, session.CollectorView) && _wsCaptureProducers.GetValueOrDefault(view) == producer
                        && await ExecuteCollectorScriptAsync(session, RowOperation(key, "closed"), CancellationToken.None) != "true"
                        && App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
                        && IsAllowedWsPopupNavigation(view.CoreWebView2?.Source))
                    {
                        listPosition.RestoreOffset = int.TryParse(listTop, out var offset) ? Math.Max(0, offset) : 0;
                        view.CoreWebView2?.Navigate("https://web.whatsapp.com/");
                    }
                }
            }
            return;
        }
        if (!Current()) return;
        var scanStatus = rows.GetArrayLength() == 0 && titleOnlyCount > 0
            ? $"扫描列表 · 本屏 {titleOnlyCount} 行仅有标题号码，尚无可核实的私聊标识"
            : rows.GetArrayLength() == 0 ? "扫描列表 · 本屏未取得可核实的私聊标识"
            : triedOpening ? "扫描列表 · 打开前复核未通过，已跳过"
            : readRows > 0 ? $"扫描列表 · 本屏 {readRows} 个已读私聊已尝试，等待下次检查"
            : $"扫描列表 · 可核实私聊中 {unread} 个未读，{rows.GetArrayLength() - unread} 个状态不明";
        SetReadVisitStatus(session, view, producer, scanStatus);
        await ExecuteCollectorScriptAsync(session, RowOperation("", "advance"), cancellationToken);
    }
}
