(function mountWsWorkbench(modulePurpose = 'ordinary', controllers = new Map(), s5Update = { pending: false, message: '' }) {
  const GROUP_MONITOR_PURPOSE = 'group-monitor';
  const S5_QA_LIVE_WS_DISABLED = 'S5_QA_LIVE_WS_DISABLED';
  const S5_QA_OFFLINE_LABEL = '离线验收';
  const monitorWorkspace = modulePurpose === GROUP_MONITOR_PURPOSE;
  const workspaceRoute = monitorWorkspace ? 'ws-group-workbench' : 'ws-workbench';
  const workspaceTitle = monitorWorkspace ? '专用 WS' : 'WS 工作台';
  const defaultWorkspaceView = monitorWorkspace ? 'group-monitor' : 'overview';
  const defaultAccountId = monitorWorkspace ? '' : 'default';
  const workspaceStorageKey = monitorWorkspace ? 'zhike.ws.group-monitor' : 'zhike.ws';
  const monitorWorkspaceViews = new Set(['group-monitor', 'groups', 'group-reading', 'members', 'accounts', 'crm', 'logs', 'settings']);
  const monitorOnlyViews = new Set(['group-monitor', 'groups', 'group-reading', 'members']);
  const core = window.ZhikeWsCore;
  const businessPages = window.ZhikeWsBusinessPages;
  const hotProfileCore = window.ZhikeHotChatProfile || {};
  const getHost = () => window.__zhikeRegistryHost;
  const readPanelCollapsed = panel => {
    try {
      const saved = localStorage.getItem(`${workspaceStorageKey}.${panel}.collapsed`);
      return saved == null ? panel === 'capture' : saved === 'true';
    } catch { return panel === 'capture'; }
  };
  const writePanelCollapsed = (panel, value) => {
    try { localStorage.setItem(`${workspaceStorageKey}.${panel}.collapsed`, String(Boolean(value))); } catch {}
  };
  const ASSIST_DRAWER_TABS = new Set(['ai', 'profile', 'reply', 'broadcast', 'export', 'diagnostics']);
  const WS_WORKSPACE_VIEW_META = Object.freeze([
    { id: 'overview', label: '工作台首页', icon: 'home', hint: '账号、采集与工作入口' },
    { id: 'accounts', label: '账号管理', icon: 'phone', hint: '多账号与连接状态' },
    { id: 'chat', label: '前台聊天', icon: 'chat-stack', hint: '收发消息、翻译和查看客户档案' },
    { id: 'group-monitor', label: '群进出监测', icon: 'layers', hint: '专用账号、进退群事件与白名单' },
    { id: 'group-reading', label: '阅读统计', icon: 'chart', hint: '按日期查看指定群消息的已读客户' },
    { id: 'groups', label: '群组管理', icon: 'layers', hint: '本机已保存的群组目录' },
    { id: 'members', label: '群成员管理', icon: 'users-group', hint: '成员事件与 CRM 关系' },
    { id: 'collection', label: '后台自动采集', icon: 'database', hint: '采集账号登录、运行状态与结果' },
    { id: 'contacts', label: '通讯录管理', icon: 'user', hint: '已同步联系人与 CRM 自动关联' },
    { id: 'ai', label: 'AI助手', icon: 'spark', hint: '队列、证据与分析结果' },
    { id: 'crm', label: monitorWorkspace ? '客户主档案' : 'CRM客户', icon: 'user', hint: monitorWorkspace ? '查看知客客户中心' : '客户主档匹配与冲突', opensCustomerCenter: monitorWorkspace },
    { id: 'tasks', label: '任务中心', icon: 'clipboard-check', hint: '跟进任务与提醒' },
    { id: 'logs', label: '操作日志', icon: 'history', hint: '审计记录、运行快照与关联查询' },
    { id: 'settings', label: '工具与设置', icon: 'settings', hint: '翻译、导入、导出与安全开关' },
  ].filter(item => monitorWorkspace ? monitorWorkspaceViews.has(item.id) : !monitorOnlyViews.has(item.id)));
  const WS_WORKSPACE_VIEW_IDS = new Set(WS_WORKSPACE_VIEW_META.filter(item => !item.opensCustomerCenter).map(item => item.id));
  function readWsWorkspaceView() {
    try {
      const value = localStorage.getItem(`${workspaceStorageKey}.workspace-view`);
      return WS_WORKSPACE_VIEW_IDS.has(value) ? value : defaultWorkspaceView;
    } catch { return defaultWorkspaceView; }
  }
  function readWsWorkspaceCollapsed() {
    try {
      const saved = localStorage.getItem(`${workspaceStorageKey}.workspace-nav-collapsed`);
      return saved == null ? false : saved === 'true';
    } catch { return false; }
  }
  function writeWsWorkspaceState(view, collapsed) {
    try {
      const normalized = WS_WORKSPACE_VIEW_IDS.has(view) ? view : defaultWorkspaceView;
      localStorage.setItem(`${workspaceStorageKey}.workspace-view`, normalized);
      localStorage.setItem(`${workspaceStorageKey}.workspace-nav-collapsed`, String(Boolean(collapsed)));
    } catch {}
  }
  function wsWorkspacePageState(view = state?.wsWorkspaceView, accountId = state?.activeAccountId) {
    const key = `${text(accountId || 'default')}:${WS_WORKSPACE_VIEW_IDS.has(view) ? view : defaultWorkspaceView}`;
    if (!state.wsWorkspacePageState[key]) state.wsWorkspacePageState[key] = { scrollTop: 0, filter: '', statusFilter: 'all', page: 1, busy: false, status: '尚未刷新', error: '' };
    return state.wsWorkspacePageState[key];
  }
  function clampAssistDrawerWidth(value) {
    const numeric = Number(value);
    return Math.min(620, Math.max(360, Number.isFinite(numeric) ? Math.round(numeric) : 460));
  }
  function assistDrawerColumnWidth(layout = $('.ws-layout')) {
    const desired = clampAssistDrawerWidth(state?.assistDrawerWidth ?? 460);
    const viewportWidth = Number(window.innerWidth || 0);
    if (viewportWidth > 0 && viewportWidth <= 900) return desired;
    const layoutWidth = Number(layout?.getBoundingClientRect?.().width || layout?.clientWidth || viewportWidth || 1280);
    const leftWidth = state?.wsWorkspaceView === 'chat' ? 0 : state?.leftCollapsed ? 48 : (viewportWidth > 0 && viewportWidth <= 1060 ? 180 : viewportWidth <= 1320 ? 204 : 232);
    const centerMin = viewportWidth > 0 && viewportWidth <= 1060 ? 300 : 360;
    const available = Math.floor(layoutWidth - leftWidth - centerMin - 16);
    return Math.max(250, Math.min(desired, available > 0 ? available : desired));
  }
  function normalizeAssistDrawerOffset(value) {
    const candidate = value && typeof value === 'object' ? value : {};
    const y = Number(candidate.y);
    const viewportHeight = Number(window.innerHeight || 900);
    // The drawer fills its page column. Keep the persisted nudge deliberately
    // small so its header and close button cannot be dragged off-screen.
    const maxY = Math.min(64, Math.max(0, viewportHeight - 180));
    return {
      // Horizontal movement is intentionally disabled. The drawer must stay
      // inside the right page column and never overlap the native WS surface.
      x: 0,
      y: Number.isFinite(y) ? Math.max(-maxY, Math.min(maxY, Math.round(y))) : 0,
    };
  }
  function readAssistDrawerState(key) {
    const defaults = { open: Number(window.innerWidth || 1440) >= 1200 && !readPanelCollapsed('right'), tab: 'profile', width: 360, offset: { x: 0, y: 0 } };
    try {
      const raw = localStorage.getItem(`${workspaceStorageKey}.assist-drawer.${key}`);
      if (raw == null) return defaults[key];
      if (key === 'open') return raw === 'true';
      if (key === 'tab') return ASSIST_DRAWER_TABS.has(raw) ? raw : defaults.tab;
      if (key === 'width') return clampAssistDrawerWidth(raw);
      if (key === 'offset') return normalizeAssistDrawerOffset(JSON.parse(raw));
    } catch {}
    return defaults[key];
  }
  function writeAssistDrawerState(key, value) {
    try {
      const normalized = key === 'width'
        ? clampAssistDrawerWidth(value)
        : key === 'tab'
          ? (ASSIST_DRAWER_TABS.has(String(value)) ? String(value) : 'ai')
          : key === 'offset'
            ? normalizeAssistDrawerOffset(value)
            : Boolean(value);
      localStorage.setItem(`${workspaceStorageKey}.assist-drawer.${key}`, key === 'offset' ? JSON.stringify(normalized) : String(normalized));
    } catch {}
  }
  const esc = value => getHost()?.esc?.(value) || String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const nowIso = () => new Date().toISOString();
  const text = value => String(value == null ? '' : value).trim();
  const accountPurpose = account => account?.purpose === GROUP_MONITOR_PURPOSE ? GROUP_MONITOR_PURPOSE : 'ordinary';
  const isGroupMonitorAccount = (id = state.activeAccountId) => accountPurpose(state.accounts.find(account => String(account.id) === String(id))) === GROUP_MONITOR_PURPOSE;
  const accountPurposeLabel = account => accountPurpose(account) === GROUP_MONITOR_PURPOSE ? '群组监测' : '普通';
  const COLLECTION_CAPABILITY_BLOCKED = 'COLLECTION_CAPABILITY_BLOCKED';
  const SHARED_PROFILE_IDENTITY_UNSUPPORTED = 'WS_SHARED_PROFILE_IDENTITY_UNSUPPORTED';
  const WS_UNOPENED_HISTORY_UNSUPPORTED = 'WS_UNOPENED_HISTORY_UNSUPPORTED';
  const unopenedHistoryUnsupported = '当前不支持采集未打开私聊的消息。可手动采集您已打开的一对一聊天中可见的消息。';
  const BLOCKED_COLLECTION_CAPABILITY = Object.freeze({ state: 'blocked', code: COLLECTION_CAPABILITY_BLOCKED, reason: '当前桌面未提供独立采集会话；前台聊天和手动导入可用。', backgroundCollection: false, automaticHistory: false, groupMonitoring: false, automaticAi: false, foregroundFallback: false, manualVisibleImport: true, collectorState: 'not-started' });
  const COLLECTOR_STATES = new Set(['not-started', 'awaiting-login', 'login-visible', 'running', 'reconnecting', 'paused', 'error']);
  const COLLECTOR_ACTION_FEATURES = Object.freeze({ 'discover-conversations': 'backgroundCollection', 'discover-group-filter': 'groupMonitoring', 'verify-group-identities': 'groupMonitoring', 'collect-all-read': 'automaticHistory', 'configure-group-monitor': 'groupMonitoring', 'start-group-monitor': 'groupMonitoring' });
  const FOREGROUND_PRESENTATION_ACTIONS = new Set(['open', 'reload', 'reconnect']);
  const COLLECTOR_SESSION_ACTIONS = new Set(['open-collector', 'hide-collector', 'pause-collector', 'resume-collector']);
  function normalizeCollectionCapability(native, purpose = accountPurpose(native)) {
    const monitor = purpose === GROUP_MONITOR_PURPOSE;
    const monitorTargets = native?.groupMonitor?.targets ?? native?.groupMonitorTargets;
    const runtime = native?.groupMonitor;
    const configuredTargetCount = Number.isSafeInteger(runtime?.configuredTargetCount) && runtime.configuredTargetCount >= 0 && runtime.configuredTargetCount <= 500 ? runtime.configuredTargetCount : 0;
    const scheduledTargetCount = native?.collectorState === 'running' && runtime?.status === 'running'
      && Number.isSafeInteger(runtime.scheduledTargetCount) && runtime.scheduledTargetCount >= 0 && runtime.scheduledTargetCount <= configuredTargetCount ? runtime.scheduledTargetCount : 0;
    const intervalSec = Number.isSafeInteger(runtime?.intervalSec) && runtime.intervalSec >= 15 && runtime.intervalSec <= 3600 ? runtime.intervalSec : 45;
    if (native?.state === 'available' && native.code === 'COLLECTION_INDEPENDENT_SESSION'
        && native.provider === 'native-independent-session' && native.protocolVersion === 1
        && native.backgroundCollection === true
        && (monitor ? native.groupMonitoring === true : native.automaticHistory === false && native.groupMonitoring === false
          && native.manualVisibleImport === true && native.discoveryCoverage === 'rendered-list-only')
        && native.automaticAi === false && native.foregroundFallback === false
        && COLLECTOR_STATES.has(native.collectorState)) {
      return { state: 'available', code: native.code, provider: native.provider, protocolVersion: 1,
        purpose, backgroundCollection: true, automaticHistory: false, groupMonitoring: monitor, automaticAi: false,
        ...(!monitor && native.backgroundReadVisits === true ? {backgroundReadVisits:true} : {}),
        ...(!monitor && native.collectorBoard === true ? {collectorBoard:true} : {}),
        discoveryCoverage: monitor ? '' : 'rendered-list-only',
        foregroundFallback: false, manualVisibleImport: !monitor && native.manualVisibleImport === true, collectorState: native.collectorState,
        reauthenticationBlocked: monitor && native.reauthenticationBlocked === true,
        groupMonitor: monitor ? { status: scheduledTargetCount > 0 ? 'running' : runtime?.recoveryRequired === false ? 'paused' : 'recovery-required',
          capacity: 500, configuredTargetCount, scheduledTargetCount, intervalSec,
          estimatedCycleSec: scheduledTargetCount * intervalSec, recoveryRequired: runtime?.recoveryRequired !== false } : undefined,
        groupMonitorTargets: monitor && scheduledTargetCount > 0 && Array.isArray(monitorTargets) ? monitorTargets : [],
        groupDiscoveryReady: monitor && typeof native.groupDiscoveryReady === 'boolean' ? native.groupDiscoveryReady : undefined,
        groupIdentityVerification: monitor && native.groupIdentityVerification === true,
        automaticGroupIdentityVerification: monitor && native.automaticGroupIdentityVerification === true,
        groupDiscoveryGeneration: monitor && typeof native.groupDiscoveryGeneration === 'string' && /^\d{1,20}:\d{1,20}$/.test(native.groupDiscoveryGeneration) ? native.groupDiscoveryGeneration : '',
        groupDirectoryLayoutRevision: monitor && Number.isSafeInteger(native.groupDirectoryLayoutRevision) && native.groupDirectoryLayoutRevision > 0 ? native.groupDirectoryLayoutRevision : undefined,
        adaptiveGroup: monitor && native.adaptiveGroup?.version === 1 ? {
          version: 1,
          dom: native.adaptiveGroup.dom === 'ready' ? 'ready' : 'unknown',
          officialApi: native.adaptiveGroup.officialApi === 'unsupported' ? 'unsupported' : 'unknown',
          accessibility: native.adaptiveGroup.accessibility === 'dom-semantics-only' ? 'dom-semantics-only' : 'unknown',
          ocr: ['unsupported', 'classification-only'].includes(native.adaptiveGroup.ocr) ? native.adaptiveGroup.ocr : 'unknown',
          visualModel: native.adaptiveGroup.visualModel === 'unsupported' ? 'unsupported' : 'unknown',
          members: native.adaptiveGroup.members === 'visible-authorized-only' ? 'visible-authorized-only' : 'unknown',
          receipts: native.adaptiveGroup.receipts === 'unsupported' ? 'unsupported' : 'unknown',
        } : undefined,
        reason: text(native.reason).slice(0, 500) || '请使用当前所选账号的手机扫码登录独立采集会话；前台聊天与后台采集分别运行，不复制登录资料。' };
    }
    return { ...BLOCKED_COLLECTION_CAPABILITY, reason: native?.state === 'blocked' && native?.code === COLLECTION_CAPABILITY_BLOCKED ? text(native.reason).slice(0, 500) || BLOCKED_COLLECTION_CAPABILITY.reason : BLOCKED_COLLECTION_CAPABILITY.reason };
  }
  function collectionCapability(accountId = state.activeAccountId) {
    const account = state.accounts.find(item => String(item.id) === String(accountId));
    return normalizeCollectionCapability(account?.collectionCapability, accountPurpose(account));
  }
  function collectionReady(feature = 'backgroundCollection', accountId = state.activeAccountId) {
    if (state.s5QaOffline) return false;
    const capability = collectionCapability(accountId);
    return !capability.reauthenticationBlocked && capability.state === 'available' && capability[feature] === true && capability.collectorState === 'running';
  }
  function rememberCollectionCapability(payload, accountId = payload?.accountId) {
    if (!payload?.collectionCapability || !accountId || String(payload.accountId || '') !== String(accountId)) return false;
    const account = state.accounts.find(item => String(item.id) === String(accountId));
    const capability = normalizeCollectionCapability(payload.collectionCapability, accountPurpose(account));
    const previous = account?.collectionCapability;
    if (capability.groupDiscoveryGeneration && capability.groupDiscoveryGeneration === previous?.groupDiscoveryGeneration
      && previous.groupDirectoryLayoutRevision > (capability.groupDirectoryLayoutRevision || 0)) {
      capability.groupDirectoryLayoutRevision = previous.groupDirectoryLayoutRevision;
    }
    const closeOldLogin = capability.reauthenticationBlocked && String(accountId) === String(state.activeAccountId)
      && state.groupMonitorLoginVisible;
    if (closeOldLogin) {
      dedicatedLoginIntent = null;
      state.groupMonitorLoginVisible = false;
    }
    if (JSON.stringify(previous) === JSON.stringify(capability)) return Boolean(closeOldLogin);
    const lifecycleChanged = !previous || previous.state !== capability.state || previous.collectorState !== capability.collectorState
      || previous.backgroundCollection !== capability.backgroundCollection || previous.automaticHistory !== capability.automaticHistory
      || previous.reauthenticationBlocked !== capability.reauthenticationBlocked || previous.groupMonitoring !== capability.groupMonitoring || previous.reason !== capability.reason;
    state.accounts = state.accounts.map(account => String(account.id) === String(accountId) ? { ...account, collectionCapability: capability } : account);
    if (String(accountId) === String(state.activeAccountId) && lifecycleChanged) {
      state.readHistoryAutoStarted = false;
      groupMonitorNativeSignature = '';
      restartBackgroundPolling();
      updateStatusDom();
    }
    const discoveryChanged = monitorWorkspace && String(accountId) === String(state.activeAccountId)
      && (previous?.groupDiscoveryReady !== capability.groupDiscoveryReady || previous?.groupDiscoveryGeneration !== capability.groupDiscoveryGeneration
        || previous?.automaticGroupIdentityVerification !== capability.automaticGroupIdentityVerification
        || previous?.groupIdentityVerification !== capability.groupIdentityVerification
        || previous?.groupDirectoryLayoutRevision !== capability.groupDirectoryLayoutRevision);
    if (monitorWorkspace && String(accountId) === String(state.activeAccountId)) {
      const monitor = state.groupMonitor;
      if (monitor.liveGeneration !== capability.groupDiscoveryGeneration || !capability.groupDiscoveryReady) {
        monitor.liveGeneration = '';
        monitor.liveGroups.clear();
        monitor.draftSelectedJid = '';
      }
      if (previous?.collectorState === 'running' && (capability.collectorState !== 'running' || previous.groupDiscoveryGeneration !== capability.groupDiscoveryGeneration || capability.groupDiscoveryReady === false)) resetGroupDiscovery();
      queueAutomaticGroupDiscovery();
    }
    return lifecycleChanged || discoveryChanged || JSON.stringify(previous?.adaptiveGroup) !== JSON.stringify(capability.adaptiveGroup);
  }
  const dedicatedRelinkMessage = '此专用账号已退出，原账号的群组和监测记录已保留。请点「登录新号码」使用独立账号。';
  function collectionBlockedResult(accountId = state.activeAccountId, feature = '') {
    const capability = collectionCapability(accountId);
    if (state.s5QaOffline) return {
      blocked: true, supported: false, started: false, retryable: false, code: S5_QA_LIVE_WS_DISABLED,
      error: '当前为离线验收。扫码请使用开始菜单中的「知客 S5 扫码验收」。', collectionCapability: capability,
    };
    if (capability.reauthenticationBlocked) return { blocked: true, supported: false, started: false, retryable: false,
      code: 'WS_DEDICATED_RELINK_REQUIRED', error: dedicatedRelinkMessage, collectionCapability: capability };
    const historyUnsupported = capability.state === 'available' && feature === 'automaticHistory';
    const code = historyUnsupported ? WS_UNOPENED_HISTORY_UNSUPPORTED : capability.state === 'available' ? 'COLLECTOR_NOT_READY' : COLLECTION_CAPABILITY_BLOCKED;
    const reason = historyUnsupported ? unopenedHistoryUnsupported : capability.state === 'available' ? collectorStatusLabel(capability) + '；请打开独立采集会话完成登录或继续采集。' : capability.reason;
    return { blocked: true, supported: false, started: false, retryable: false, code, error: `${code}：${reason}`, collectionCapability: capability };
  }
  function rejectCollectionAction(context = captureContext(''), feature = '') {
    const result = collectionBlockedResult(context.accountId, feature);
    if (!contextCurrent(context)) return result;
    state.error = result.error;toast(result.error, 'x');render();return result;
  }
  function collectionCapabilityNotice(accountId = state.activeAccountId) {
    if (state.s5QaOffline) return '';
    const capability = collectionCapability(accountId);
    if (capability.reauthenticationBlocked) return `<p class="ws-coverage-warning" role="status">${esc(dedicatedRelinkMessage)}</p>`;
    if (capability.backgroundReadVisits) return '<p class="ws-coverage-warning" role="status">后台逐个打开已确认已读的私聊并采集消息，跳过未读和状态不明的会话。</p>';
    if (monitorWorkspace || isGroupMonitorAccount(accountId)) {
      if (state.networkStatus || capability.collectorState === 'running' || state.wsWorkspaceView === 'group-monitor') return '';
      return `<p class="ws-coverage-warning" role="status" data-collection-capability="${esc(capability.state)}">${esc(capability.state === 'available' ? '请在群进出监测页面打开监测账号的采集会话。' : '监测采集会话暂不可用。已保存的群组和事件可以查看。')}</p>`;
    }
    if (capability.state === 'available') return `<p class="ws-coverage-warning" role="status" data-collection-capability="available">网页采集会话：${esc(collectorStatusLabel(capability))}。${capability.collectorState==='running' ? '' : '使用独立网页登录。'}${capability.discoveryCoverage==='rendered-list-only' ? '此网页会话仅同步可见列表。' : ''}</p>`;
    const result = collectionBlockedResult(accountId);
    return `<p class="ws-coverage-warning" role="status" data-collection-capability="blocked">${esc(result.error)}</p>`;
  }
  function collectionControlAttributes(feature = 'backgroundCollection') {
    return collectionReady(feature) ? '' : `disabled aria-disabled="true" title="${esc(collectionBlockedResult(state.activeAccountId, feature).error)}"`;
  }
  function collectorStatusLabel(capability = collectionCapability()) {
    if (state.s5QaOffline || state.networkStatus) return workspaceConnectionLabel();
    if (capability.reauthenticationBlocked) return '原账号已退出，采集已暂停';
    if (capability.state !== 'available') return '后台采集不可用';
    if (capability.collectorState === 'running' && capability.groupMonitoring) return '采集会话就绪';
    if (capability.collectorState === 'running' && capability.backgroundReadVisits) return '运行中 · 后台采集已读私聊';
    if (capability.collectorState === 'running' && capability.discoveryCoverage === 'rendered-list-only') return '运行中 · 自动同步会话列表';
    return ({ 'not-started': '采集会话未启动', 'awaiting-login': '采集会话等待扫码', 'login-visible': '正在显示采集登录页', running: '后台采集中', reconnecting: '等待连接恢复', paused: '后台采集已暂停', error: '采集会话异常' })[capability.collectorState];
  }
  function renderCollectorControls() {
    if (state.s5QaOffline) return '';
    const capability = collectionCapability();
    if (capability.state !== 'available') return '';
    const busy = (state.busy?.collector || capability.reauthenticationBlocked) ? 'disabled aria-disabled="true"' : '';
    const running = capability.collectorState === 'running';
    if (isGroupMonitorAccount()) return `<div class="ws-runtime-actions" data-collector-controls><button type="button" class="btn small" data-ws-action="${state.groupMonitorLoginVisible ? 'hide-collector' : 'open-collector'}" data-ws-collector-intent="${running || capability.collectorState === 'paused' ? 'inspect' : 'login'}" ${busy}>${state.groupMonitorLoginVisible ? '收起登录页' : running ? '打开监测账号页面' : '扫码登录监测账号'}</button>${running ? `<button type="button" class="btn small" data-ws-action="pause-collector" ${busy}>暂停采集会话</button>` : `<button type="button" class="btn small primary" data-ws-action="resume-collector" ${busy}>开始／继续采集会话</button>`}</div>`;
    return `<div class="ws-runtime-actions" data-collector-controls><button type="button" class="btn small" data-ws-action="open-collector" ${busy}>${running ? '打开采集会话' : '采集会话扫码登录'}</button><button type="button" class="btn small" data-ws-action="hide-collector" ${busy}>返回前台聊天</button>${running ? `<button type="button" class="btn small" data-ws-action="pause-collector" ${busy}>暂停后台采集</button>` : `<button type="button" class="btn small primary" data-ws-action="resume-collector" ${busy}>${capability.collectorState === 'paused' ? '继续后台采集' : '登录后开始采集'}</button>`}</div>`;
  }
  async function collectorAction(action, buttonIntent = '') {
    if (state.s5QaOffline || !COLLECTOR_SESSION_ACTIONS.has(action) || state.busy.collector) return;
    const context = captureContext('');
    if (collectionCapability(context.accountId).state !== 'available') return rejectCollectionAction(context);
    const operation = state.collectorActionSequence = Number(state.collectorActionSequence || 0) + 1;
    const monitorAccount = isGroupMonitorAccount(context.accountId);
    const board = !monitorAccount && collectionCapability(context.accountId).collectorBoard === true;
    let openIntent = null;
    if (monitorAccount) {
      dedicatedLoginIntent = null;
      if (action === 'open-collector') {
        const capability = collectionCapability(context.accountId);
        const requestId = buttonIntent !== 'inspect' && capability.collectorState !== 'running' && capability.collectorState !== 'paused'
          ? window.crypto?.randomUUID?.().replaceAll('-', '') : '';
        openIntent = { autoResumeAfterLogin: Boolean(requestId), dedicatedLoginRequestId: requestId || '' };
        if (requestId) dedicatedLoginIntent = { ...context, requestId };
      }
    }
    if (!monitorAccount && action === 'open-collector') {
      ordinaryPresentationRequest = null;
      const capability = collectionCapability(context.accountId);
      const requestId = ['not-started', 'awaiting-login', 'error'].includes(capability.collectorState)
        ? window.crypto?.randomUUID?.().replaceAll('-', '') : '';
      openIntent = { autoResumeAfterLogin: Boolean(requestId), dedicatedLoginRequestId: requestId || '' };
    }
    state.busy.collector = true;
    if (monitorAccount && action === 'pause-collector') resetGroupDiscovery();
    try {
      if (action === 'open-collector' || action === 'hide-collector') {
        state.wsWorkspaceView = monitorAccount ? 'group-monitor' : board ? 'collection' : 'chat';
        writeWsWorkspaceState(state.wsWorkspaceView, state.wsWorkspaceNavCollapsed);
        if (monitorAccount && action === 'open-collector') state.groupMonitorLoginVisible = true;
        render({ skipNativeResize: true });
      }
      if (action === 'open-collector' || action === 'resume-collector') startBackgroundRuntime();
      const result = await wsBridge(action, context, openIntent, { present: !board && action === 'open-collector' });
      assertContext(context);
      if (result?.ok === false || result?.error) throw new Error(result.error || '采集会话操作失败。');
      if (state.s5QaOffline || !ownsWorkspace()) return;
      state.error = '';
      if (!board && !monitorAccount && action === 'hide-collector') ordinaryPresentationAccount = context.accountId;
      if (monitorAccount && action === 'hide-collector') state.groupMonitorLoginVisible = false;
      if (monitorAccount && action === 'resume-collector') state.groupMonitorLoginVisible = false;
      if (monitorAccount) {
        if (action === 'pause-collector') resetGroupDiscovery();
        if (action === 'resume-collector' && ownsWorkspace()) await wsBridge('hide', context);
        await loadGroupMonitor({ silent: true });
      } else if (collectionReady('automaticHistory', context.accountId)) void refreshCollectionSummary({ background: true });
      return result;
    } catch (error) {
      if (!state.s5QaOffline && contextCurrent(context)) {
        if (monitorAccount && action === 'open-collector') { dedicatedLoginIntent = null; state.groupMonitorLoginVisible = false; }
        state.error = error.message || '采集会话操作失败。';
        toast(state.error, 'x');
      }
    } finally {
      if (operation === state.collectorActionSequence) {
        state.busy.collector = false;
        render({ skipNativeResize: true });
        if (monitorAccount) queueAutomaticGroupDiscovery();
      }
    }
  }
  function createGroupMonitorState(accountId = 'default') {
    return { accountId: String(accountId || 'default'), profile: null, health: null, events: [], loading: false, readComplete: null, busy: false, error: '', statusFilter: 'all', draftJid: '', draftName: '', draftSelectedJid: '', lastLoadedAt: '', catalog: [], catalogLoadedAt: '', catalogSync: null, catalogError: '', catalogRefreshPending: false, directoryWaiting: false, liveGroups: new Map(), liveGeneration: '', discovery: null, latestVerification: null };
  }
  const CONVERSATION_RENDER_BATCH = 120;
  const VERIFIED_NATIVE_DIRECTION_SOURCE_MAP = new Map([
    ['class-message-out', 'send'], ['class-message-in', 'receive'],
    ['data-id-outgoing', 'send'], ['data-id-incoming', 'receive'],
    ['icon-tail-out', 'send'], ['icon-tail-in', 'receive'],
    ['palette-outgoing', 'send'], ['palette-incoming', 'receive'],
    ['geometry-align-outgoing', 'send'], ['geometry-align-incoming', 'receive'],
    ['geometry-right', 'send'], ['geometry-left', 'receive'],
  ]);
  const state = {
    active: false,
    // `active` only describes whether the WS route is currently visible.
    // Once the user has opened WS successfully, `backgroundActive` keeps the
    // account-scoped collection/AI pipeline alive while another Zhike page is
    // displayed or the desktop window is minimised.
    backgroundActive: false,
    accounts: [],
    activeAccountId: defaultAccountId,
    accountBusy: false,
    accountPurposeBusy: false,
    accountFormOpen: false,
    accountFormName: '',
    accountFormId: '',
    accountFormError: '',
    accountLoadSequence: 0,
    accountListAdditions: null,
    sharedProfilePairingUnsupported: false,
    accountPresentationGeneration: 0,
    connectionAttemptGeneration: 0,
    networkStatus: window.navigator?.onLine === false ? 'offline' : '',
    s5QaOffline: false,
    customerQaWorkspace: false,
    pendingRestoreAccountId: '',
    currentConversationId: '',
    conversationSelectionManual: false,
    conversations: [],
    conversationWatermarks: new Map(),
    messages: [],
    historyCoverage: { loaded: 0, total: 0, complete: false },
    replies: [],
    settings: core.normalizeTranslationSettings({}),
    aiEnabled: true,
    wsStatus: '未连接',
    wsDetail: '',
    wsErrorCategory: '',
    analysis: null,
    analysisMeta: null,
    archive: null,
    archiveError: '',
    hotProfile: null,
    hotProfileError: '',
    hotProfileBusy: false,
    hotProfileEdits: Object.create(null),
    hotProfileColorDraft: '',
    crmSyncStatus: '',
    aiBusy: false,
    translationBusy: new Set(),
    busy: { import: false, customer: false, followup: false, reply: false, capture: false, connection: false, readHistory: false },
    leftCollapsed: readPanelCollapsed('left'),
    rightCollapsed: readPanelCollapsed('right'),
    captureCollapsed: readPanelCollapsed('capture'),
    messageCollapsed: readPanelCollapsed('messages'),
    // The manual import and local transcript are useful while reviewing a
    // conversation, but they should not permanently consume the WS viewport.
    // Keep their individual collapsed states and add a persisted master
    // switch so the operator can hand the whole lower band back to WhatsApp.
    localPanelsCollapsed: readPanelCollapsed('local-panels'),
    manualToolsVisible: false,
    assistDrawerOpen: readAssistDrawerState('open'),
    assistDrawerTab: readAssistDrawerState('tab'),
    assistDrawerWidth: readAssistDrawerState('width'),
    assistDrawerOffset: readAssistDrawerState('offset'),
    loginLayoutExpanded: false,
    mobilePanel: 'center',
    // The WS route owns this secondary navigation. It is deliberately
    // separate from the application's main sidebar and never controls the
    // WebView/Worker lifecycle.
    wsWorkspaceView: !monitorWorkspace && (window.__ZHIKE_OPEN_COLLECTION__ || window.customElements?.get('zhike-private-archive')) ? 'collection' : readWsWorkspaceView(),
    wsWorkspaceNavCollapsed: readWsWorkspaceCollapsed(),
    wsWorkspacePageState: Object.create(null),
    captureDirection: 'receive',
    conversationQuery: '',
    conversationWindowStart: 0,
    translationStatus: '翻译服务未检测',
    // 群发始终先生成可审计的发送计划。只有当前台 WS 会话与队列目标
    // 一致时才允许 native bridge 发送，避免后台采集或误切会话造成串发。
    broadcast: {
      selectedIds: new Set(),
      originalText: '',
      translatedText: '',
      targetLanguage: '',
      caption: '',
      attachments: [],
      uploading: false,
      plan: null,
      loading: false,
      error: '',
      lastBatchId: '',
    },
    export: { running: false, includeMedia: true, error: '', lastFileName: '' },
    loading: false,
    accountsLoading: false,
    lastLoadedAt: '',
    drafts: new Map(),
    analysisEligibility: null,
    createExternalId: '',
    createTitle: '',
    error: '',
    collectionRun: null,
    readHistorySkipped: [],
    readHistoryAutoStarted: false,
    followupAlerts: [],
    summaryLoaded: { collection: false, followups: false, ai: false },
    discoveredConversations: [],
    // Keep the raw group rows from the logged-in WS list separate from the
    // customer/AI inventory. Ordinary groups remain excluded from collection,
    // but the operator must be able to select one to explicitly bind it for
    // group monitoring without first knowing its internal JID.
    discoveredGroupConversations: [],
    // Account-scoped catalog returned by the native collector. This is kept
    // separate from the rendered conversation list so a virtualized/hidden
    // group can still be selected for monitoring.
    groupCatalog: [],
    groupMembers: { accountId: '', rows: [], enabled: null, error: '' },
    visibleConversationFingerprint: '',
    collectionRefreshing: false,
    collectionRefreshQueued: false,
    previewAnalysisSignatures: new Map(),
    analysisRefreshPending: new Set(),
    listSyncBusy: false,
    aiQueueStats: { queued: 0, running: 0, retryable: 0, completed: 0, failed: 0, deadLetter: 0, retryCount: 0, total: 0 },
    aiBackgroundError: '',
    groupMonitor: createGroupMonitorState(),
    groupMonitorLoginVisible: false,
    groupExclusions: { entries: [], audit: [], drafts: {}, pending: null, page: 1, busy: false, read: null, error: '' },
  };
  let rendering = false;
  let observer;
  let browserResizeObserver;
  let browserResizeObservedHost;
  let settingsSaveTimer;
  let settingsSaveSequence = 0;
  let collectionRefreshTimer;
  let groupMonitorRefreshTimer;
  let groupMonitorNativeSignature = '';
  const automaticGroupDiscoveryAttempts = new Map();
  let automaticGroupDiscoveryQueued = false;
  let automaticVerificationTimer;
  let dedicatedLoginIntent = null;
  let groupDiscoveryReadinessCheck = null;
  let groupDiscoveryPageGeneration = 0;
  let groupAliasPress = null;
  let backgroundStartPromise = null;
  let ordinaryPresentationAccount = '';
  let ordinaryPresentationRequest = null;
  let networkProbeGeneration = 0;
  let visibleCaptureRequest = null;
  let visibleIncrementalRequest = null;
  const visibleIncrementalStates = new Map();
  let pendingVisibleSelection = null;
  let visibleCaptureRefreshSequence = 0;
  const visibleCaptureReceipts = new Map();
  let accountListStale = false;
  let newNumberLogin = null;
  let backgroundGeneration = 0;
  let backgroundStartGeneration = 0;
  let loadSequence = 0;
  let aiPumpPromise = null;
  let aiPumpController = null;
  const pendingAiAccounts = new Set();
  const aiCandidateCursors = new Map();
  // Reopening the paid consumer requires an independently reviewed release gate.
  const AUTOMATIC_ANALYSIS_ENABLED = false;
  let manualAiController = null;
  // ResizeObserver can emit several notifications while the three-column
  // layout settles. Keep only one frame and one native bridge call in flight;
  // otherwise each notification queues a WebView2 round-trip and makes
  // scrolling/dragging feel sticky.
  let resizeFramePending = false;
  let resizeInFlight = false;
  let resizePending = false;
  let lastResizeBounds = '';
  let lastResizeGeometry = null;
  let conversationLoadFrame = 0;
  let assistDrawerResize = null;
  let assistDrawerMove = null;
  let assistPointerListenersBound = false;
  let bootRetryTimer = null;
  let bootInitialized = false;
  const assistPointerMoveHandler = event => { handleAssistDrawerResizeMove(event); handleAssistDrawerMove(event); };
  const assistPointerUpHandler = event => { handleAssistDrawerResizeEnd(event); handleAssistDrawerMoveEnd(event); };
  const assistPointerCancelHandler = event => { handleAssistDrawerResizeEnd(event); handleAssistDrawerMoveEnd(event); };
  function bindAssistPointerListeners() {
    if (assistPointerListenersBound) return;
    assistPointerListenersBound = true;
    document.addEventListener('pointermove', assistPointerMoveHandler, { passive: false });
    document.addEventListener('pointerup', assistPointerUpHandler, { passive: true });
    document.addEventListener('pointercancel', assistPointerCancelHandler, { passive: true });
  }
  function unbindAssistPointerListeners() {
    if (!assistPointerListenersBound || assistDrawerResize || assistDrawerMove) return;
    assistPointerListenersBound = false;
    document.removeEventListener('pointermove', assistPointerMoveHandler);
    document.removeEventListener('pointerup', assistPointerUpHandler);
    document.removeEventListener('pointercancel', assistPointerCancelHandler);
  }
  let assistDrawerReturnFocus = null;

  function restartBackgroundPolling() {
    clearInterval(collectionRefreshTimer);
    collectionRefreshTimer = undefined;
    clearInterval(groupMonitorRefreshTimer);
    groupMonitorRefreshTimer = undefined;
    if (!state.backgroundActive) return;
    collectionRefreshTimer = setInterval(() => {
      if (monitorWorkspace) {
        if (activeAccount()) {
          void loadGroupMonitor({ background: true, silent: true });
          if (collectionCapability().automaticGroupIdentityVerification) queueAutomaticGroupDiscovery();
          else if (collectionCapability().groupIdentityVerification && collectionCapability().collectorState === 'running')
            void refreshGroupDiscoveryReadiness();
        }
        return;
      }
      scheduleEnabledAiAccounts();
      void refreshFrontAccountUnread();
      if (collectionReady('backgroundCollection')) void refreshCollectionSummary({ background: true });
    }, 12000);
  }
  const refreshPollingVisibility = () => { if (state.backgroundActive) restartBackgroundPolling(); };
  if (window.ZhikeDesktopPerformance?.pauseHiddenPolling) window.ZhikeDesktopPerformance.pauseHiddenPolling(refreshPollingVisibility, refreshPollingVisibility);
  else document.addEventListener('visibilitychange', refreshPollingVisibility);

  function activeAccount() {
    return state.accounts.find(item => String(item.id) === String(state.activeAccountId)) || null;
  }
  function accountStatusLabel(account) {
    if (state.s5QaOffline || state.networkStatus) return workspaceConnectionLabel();
    if (accountPurpose(account) === GROUP_MONITOR_PURPOSE) return collectorStatusLabel(collectionCapability(account.id));
    const status = account?.status || (String(account?.id) === 'default' ? '未连接' : '未连接');
    // The server deliberately clears stale runtime status after restart. Keep
    // that honest while showing reconnect context from the persisted last
    // observation, instead of making the account look silently lost.
    if (status === '未连接' && account?.lastKnownStatus === '已连接' && account?.lastSeen) return '待检测';
    return status;
  }
  function workspaceConnectionLabel() {
    if (state.s5QaOffline) return S5_QA_OFFLINE_LABEL;
    return ({ offline: '网络已断开', checking: '正在检测连接', unverified: '连接待确认' })[state.networkStatus] || '';
  }
  function renderWorkspaceConnectionNotice() {
    if (state.s5QaOffline) return '<p class="ws-muted" role="status" data-ws-qa-offline><strong>离线验收</strong>。如需扫码，请先关闭知客，从开始菜单打开「知客 S5 扫码验收」，再在确认对话框中点击“是”。</p>';
    const message = ({
      offline: '网络已断开，本机已保存的数据仍可查看。',
      checking: '正在检测当前 WhatsApp 连接。',
      unverified: '暂时无法确认 WhatsApp 连接，请重试检测。',
    })[state.networkStatus];
    if (!message) return '';
    const retry = state.networkStatus === 'unverified' && activeAccount()
      ? '<button type="button" class="btn small" data-ws-action="retry-network-probe">重试检测</button>' : '';
    return `<div class="ws-coverage-warning" role="status" data-ws-network-status="${state.networkStatus}"><span>${message}</span> ${retry}</div>`;
  }
  function setQaOfflineMode() {
    if (state.s5QaOffline) return;
    state.s5QaOffline = true;
    state.wsStatus = S5_QA_OFFLINE_LABEL;
    state.wsDetail = '';
    state.wsErrorCategory = '';
    state.error = '';
    state.groupMonitorLoginVisible = false;
    resetGroupDiscovery();
    state.networkStatus = '';
    ++networkProbeGeneration;
    render();
  }
  function markQaOfflineWorkspaces() {
    for (const controller of controllers.values()) controller.setQaOfflineMode();
  }
  function accountDisplayName(account) {
    return text(account?.displayName || account?.id || 'WS 账号');
  }
  function unreadMessageCount(value) {
    const count = Number(value);
    return Number.isSafeInteger(count) && count > 0 ? count : 0;
  }
  let frontUnreadSnapshot = null;
  let frontUnreadPending = false;
  function frontUnreadLabel(total) {
    return total ? `${total.toLocaleString('zh-CN')} 条已同步未读消息` : '当前无已同步未读消息';
  }
  function frontUnreadBadge(total) { return total > 99 ? '99+' : String(total); }
  async function refreshFrontAccountUnread() {
    if (frontUnreadPending || !ownsWorkspace() || state.wsWorkspaceView !== 'chat' || state.s5QaOffline) return;
    frontUnreadPending = true;
    try {
      const result = await api('/api/ws/unread-counts');
      if (!Array.isArray(result.accounts)) return;
      frontUnreadSnapshot = new Map(result.accounts.map(account => [String(account.id), unreadMessageCount(account.unreadCount)]));
      if (!ownsWorkspace() || state.wsWorkspaceView !== 'chat') return;
      for (const node of $$('.ws-front-account-unread[data-unread-account]')) {
        const total = frontUnreadSnapshot.get(node.dataset.unreadAccount) ?? 0;
        const label = frontUnreadLabel(total);
        if (node.getAttribute('aria-label') === label) continue;
        node.setAttribute('aria-label', label);
        node.title = label;
        const badge = node.querySelector('b');
        if (badge) { badge.hidden = !total; badge.textContent = frontUnreadBadge(total); }
      }
    } catch {} finally { frontUnreadPending = false; }
  }
  let foregroundTabIds;
  const foregroundTabsKey = 'zhike.ws.foreground-tabs.v1';
  function foregroundAccounts() {
    const ordinary = state.accounts.filter(account => accountPurpose(account) === 'ordinary');
    if (foregroundTabIds === undefined) {
      try {
        const ids = JSON.parse(localStorage.getItem(foregroundTabsKey));
        if (Array.isArray(ids)) foregroundTabIds = new Set(ids.filter(id => typeof id === 'string'));
      } catch {}
    }
    // On upgrade retain the default tab and accounts with a known foreground login.
    return ordinary.filter(account => foregroundTabIds ? foregroundTabIds.has(String(account.id))
      : account.id === defaultAccountId || account.lastKnownStatus === '已连接');
  }
  function rememberForegroundAccount(id) {
    foregroundTabIds ??= new Set(foregroundAccounts().map(account => String(account.id)));
    foregroundTabIds.add(String(id));
    try { localStorage.setItem(foregroundTabsKey, JSON.stringify([...foregroundTabIds])); } catch {}
  }
  function renderTopOrdinaryAccount() {
    const accounts = foregroundAccounts();
    const accountId = String(state.activeAccountId || '');
    const totals = frontUnreadSnapshot ?? new Map();
    if (!frontUnreadSnapshot) for (const row of state.conversations) {
      const id = String(row.accountId || 'default');
      totals.set(id, (totals.get(id) ?? 0) + unreadMessageCount(row.unreadCount));
    }
    const items = accounts.map(account => {
      const id = String(account.id);
      const total = totals.get(id) ?? 0;
      const unread = frontUnreadLabel(total);
      return `<button type="button" class="ws-front-account-button" data-ws-action="switch-account" data-account-id="${esc(id)}" aria-pressed="${id === accountId}" ${state.accountBusy ? 'disabled' : ''}>
        <span>${esc(accountDisplayName(account))}</span>
        <span class="ws-front-account-unread" data-unread-account="${esc(id)}" aria-label="${esc(unread)}" title="${esc(unread)}"><b aria-hidden="true" ${total ? '' : 'hidden'}>${frontUnreadBadge(total)}</b></span>
      </button>`;
    }).join('');
    const available = state.accounts.filter(account => accountPurpose(account) === 'ordinary' && !accounts.includes(account));
    const picker = available.length ? `<label>添加到前台 <select data-ws-foreground-picker><option value="">选择已保存账号</option>${available.map(account => `<option value="${esc(account.id)}">${esc(accountDisplayName(account))}</option>`).join('')}</select></label>` : '';
    return `<div class="ws-front-account" role="group" aria-label="普通 WS 账号">${items || '<span>暂无前台账号</span>'}${picker}</div>`;
  }
  function accountStorageKey() { return `${workspaceStorageKey}.activeAccountId`; }
  function readStoredAccountId() {
    try {
      const stored = localStorage.getItem(accountStorageKey());
      // The dedicated workspace can inherit a legacy selection after
      // loadAccounts verifies that it belongs to the dedicated purpose.
      return text(stored ?? (monitorWorkspace ? localStorage.getItem('zhike.ws.activeAccountId') : '')) || defaultAccountId;
    } catch { return defaultAccountId; }
  }
  function writeStoredAccountId(id) { try { localStorage.setItem(accountStorageKey(), String(id || '')); } catch {} }
  function captureContext(conversationId = state.currentConversationId) {
    return { accountId: String(state.activeAccountId), conversationId: String(conversationId || ''), sequence: Number(state.accountLoadSequence || 0) };
  }
  function contextCurrent(context) {
    if (context?.section && Object.hasOwn(resultSections,context.section)) {
      return viewingAllResults() && resultSections[context.section].generation === context.generation
        && resultAccount(context.section)?.id === context.accountId;
    }
    if (context?.backgroundAi === true) {
      return state.backgroundActive && context.generation === backgroundGeneration
        && state.accounts.some(account => String(account.id) === context.accountId && account.purpose !== 'group-monitor');
    }
    return core.contextCurrent(context, { accountId: state.activeAccountId, conversationId: state.currentConversationId, sequence: state.accountLoadSequence });
  }
  function assertContext(context) { if (!contextCurrent(context)) throw new Error('WS 账号已切换，已丢弃过期操作。'); }
  function aiCancellationError(message = 'AI 分析已取消。') {
    const error = new Error(message);
    error.name = 'AbortError';
    error.code = 'CANCELLED';
    return error;
  }
  function isAiCancellation(error, signal = null) {
    return Boolean(signal?.aborted || error?.name === 'AbortError' || error?.code === 'CANCELLED' || /取消|cancelled|canceled|WS 账号已切换|过期操作/i.test(String(error?.message || '')));
  }
  function throwIfAiCancelled(signal) {
    if (signal?.aborted) throw aiCancellationError();
  }
  function cancelBackgroundAiPump() {
    pendingAiAccounts.clear();
    aiPumpController?.abort?.();
    return aiPumpPromise || Promise.resolve();
  }
  function cancelAllAiWork() {
    const pending = cancelBackgroundAiPump();
    manualAiController?.abort?.();
    return pending;
  }
  function startBackgroundRuntime() {
    const started = !state.backgroundActive;
    state.backgroundActive = true;
    if (started) {
      backgroundGeneration += 1;
      state.readHistoryAutoStarted = false;
    }
    restartBackgroundPolling();
    return started;
  }
  function stopBackgroundRuntime() {
    clearTimeout(automaticVerificationTimer);
    dedicatedLoginIntent = null;
    if (!state.backgroundActive && !collectionRefreshTimer && !groupMonitorRefreshTimer) return;
    state.backgroundActive = false;
    backgroundGeneration += 1;
    ++state.accountLoadSequence;
    ++loadSequence;
    void cancelAllAiWork();
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = undefined;
    ++settingsSaveSequence;
    state.loading = false;
    state.accountsLoading = false;
    state.accountBusy = false;
    state.aiBusy = false;
    state.collectionRefreshing = false;
    state.collectionRefreshQueued = false;
    state.listSyncBusy = false;
    state.readHistoryAutoStarted = false;
    state.busy.import = false;
    leaveCustomerOperation();
    cancelFollowupPreparation();
    state.busy.reply = false;
    state.busy.capture = false;
    visibleCaptureRequest = null;
    pendingVisibleSelection = null;
    state.busy.connection = false;
    state.busy.readHistory = false;
    state.collectorActionSequence = Number(state.collectorActionSequence || 0) + 1;
    state.busy.collector = false;
    state.translationBusy.clear();
    clearInterval(collectionRefreshTimer);
    collectionRefreshTimer = undefined;
    clearInterval(groupMonitorRefreshTimer);
    groupMonitorRefreshTimer = undefined;
    groupMonitorNativeSignature = '';
    resetGroupDiscovery();
    state.groupMonitor.loading = false;
    state.groupMonitor.readComplete = null;
    state.groupMonitor.busy = false;
    state.groupMonitor.directoryWaiting = false;
  }
  async function loadAccounts() {
    const sequence = ++state.accountLoadSequence;
    const pausingCapture = pauseVisibleIncrementalCapture();
    const additions = state.accountListAdditions = new Map();
    state.accountsLoading = true;
    state.error = '';
    render();
    try {
      const result = await core.retryTransient(async () => {
        if (!window.zhikeDesktop?.wsAccounts) throw new Error('当前页面没有桌面 WS 账号能力。');
        const response = await window.zhikeDesktop.wsAccounts({ action: 'list' });
        if (!response || !Array.isArray(response.accounts)) throw new Error('WS 账号列表暂未准备好。');
        // Do not replace a previously loaded list with a transient empty
        // response. The backend repairs the default row, but this guard also
        // protects the first render while the service is still opening its
        // SQLite profile.
        if (!response.accounts.length) throw new Error('WS 账号列表为空，正在重试。');
        return response;
      }, { attempts: 6, delayMs: attempt => Math.min(1200, 100 * (2 ** attempt)) });
      await pausingCapture;
      if (result.s5QaOffline === true) markQaOfflineWorkspaces();
      if (sequence !== state.accountLoadSequence) return;
      state.customerQaWorkspace = result.customerQaWorkspace === true && !state.s5QaOffline;
      const pairing = result.sharedProfilePairing;
      state.sharedProfilePairingUnsupported = pairing?.supported === false && pairing.code === SHARED_PROFILE_IDENTITY_UNSUPPORTED;
      const loadedAccounts = new Map(result.accounts.filter(account => account.enabled !== false && accountPurpose(account) === modulePurpose)
        .map(account => [String(account.id), account]));
      const fallbackAccounts = [...loadedAccounts.values()].filter(account => !additions.has(String(account.id)));
      for (const [id, account] of additions) if (!loadedAccounts.has(id)) loadedAccounts.set(id, account);
      state.accounts = [...loadedAccounts.values()];
      if (!monitorWorkspace && foregroundTabIds === undefined && state.accounts.length) {
        const existing = foregroundAccounts();
        if (foregroundTabIds === undefined) {
          foregroundTabIds = new Set(existing.map(account => String(account.id)));
          try { localStorage.setItem(foregroundTabsKey, JSON.stringify([...foregroundTabIds])); } catch {}
        }
      }
      const pending = state.pendingRestoreAccountId;
      const preferred = pending || readStoredAccountId();
      const selected = loadedAccounts.get(!pending && additions.size ? state.activeAccountId : preferred)
        || fallbackAccounts.find(item => String(item.id) === defaultAccountId)
        || fallbackAccounts[0];
      const selectedId = String(selected?.id || '');
      if (selectedId !== state.activeAccountId) resetAccountPresentation(selectedId);
      if (pending && preferred !== selectedId) state.error = '上一个账号已不存在，请重新选择账号。';
      state.pendingRestoreAccountId = '';
      writeStoredAccountId(selectedId);
      const active = activeAccount();
      if (active && !state.s5QaOffline) {
        try {
          const status = await wsBridge('status', captureContext(''));
          if (sequence === state.accountLoadSequence) updateAccountStatus(status);
        } catch (error) {
          if (sequence === state.accountLoadSequence) state.error = `WS 账号状态检测失败：${String(error?.message || '桌面视图暂不可用').slice(0, 200)}`;
        }
      }
    } catch (error) {
      if (sequence === state.accountLoadSequence) state.error = error.message || 'WS 账号列表加载失败。';
    } finally {
      if (state.accountListAdditions === additions) state.accountListAdditions = null;
      if (sequence === state.accountLoadSequence) { state.accountsLoading = false; render(); }
    }
  }
  function updateAccountStatus(payload) {
    if (state.s5QaOffline) return;
    const id = text(payload?.accountId);
    if (!id || !state.accounts.some(account => String(account.id) === id)) return;
    const login = dedicatedLoginIntent;
    const completedLogin = login && payload.collectorOnly === true && payload.dedicatedLoginCompleted === true
      && payload.dedicatedLoginRequestId === login.requestId && login.accountId === id && contextCurrent(login)
      && isGroupMonitorAccount(id) && normalizeCollectionCapability(payload.collectionCapability, GROUP_MONITOR_PURPOSE).collectorState === 'running';
    if (completedLogin) {
      dedicatedLoginIntent = null;
      state.groupMonitorLoginVisible = false;
    }
    rememberVisibleIncrementalCapture(payload);
    const capabilityChanged = rememberCollectionCapability(payload, id);
    if (completedLogin) {
      queueAutomaticGroupDiscovery();
      if (ownsWorkspace()) render({ skipNativeResize: true });
    }
    // Native heartbeats are emitted by both the visible read-only probe and
    // the isolated collector. They carry telemetry only; rebuilding the
    // entire WS shell for every tick detaches the browser anchor long enough
    // to make the live WhatsApp surface visibly shake.
    const isBackgroundTick = payload?.eventName === 'background-tick' || payload?.background === true;
    const current = state.accounts.find(item => String(item.id) === id);
    const nextStatus = payload.status || current?.status;
    const nextDetail = payload.collectorOnly === true ? current?.statusDetail : payload.detail || current?.statusDetail;
    const isTelemetryTick = payload?.eventName === 'background-tick' && !text(payload?.detail);
    const statusChanged = Boolean(current && current.status !== nextStatus);
    const detailChanged = Boolean(current && current.statusDetail !== nextDetail);
    if (statusChanged || detailChanged) state.accounts = state.accounts.map(item => String(item.id) === id ? { ...item, status: nextStatus, statusDetail: nextDetail } : item);
    if (payload?.status) updateAccountStatusDom(id, nextStatus);
    if (id === String(state.activeAccountId) && payload.status
        && !(isTelemetryTick && payload.status === state.wsStatus)) setStatus(payload.status, payload.detail || '');
    const host = getHost();
    if ((capabilityChanged || (!isBackgroundTick && statusChanged)) && id === String(state.activeAccountId) && state.active && host?.state?.view === workspaceRoute) render({ skipNativeResize: true });
  }
  // Background account probes must update only the account rail. Re-rendering
  // the entire shell here would detach the native WebView anchor and recreate
  // the visible WhatsApp surface, which is the source of the periodic shake
  // users saw while another account was being inspected.
  function updateAccountStatusDom(accountId, status) {
    const id = text(accountId);
    if (!ownsWorkspace() || !id || !status) return;
    const row = Array.from(document.querySelectorAll('.ws-account-row[data-account-id]'))
      .find(node => String(node.getAttribute('data-account-id') || '') === id);
    if (!row) return;
    const account = state.accounts.find(item => String(item.id) === id);
    if (state.networkStatus || accountPurpose(account) === GROUP_MONITOR_PURPOSE) status = accountStatusLabel(account);
    const statusNode = row.querySelector('.ws-account-status');
    if (statusNode) {
      statusNode.textContent = status;
      statusNode.dataset.status = status;
    }
    if (account?.lastSeen) row.title = `上次状态：${account.lastKnownStatus || status} · ${displayTime(account.lastSeen)}`;
  }
  function openAccountForm() {
    if (state.accountBusy || state.accountPurposeBusy) return;
    state.accountFormOpen = true;
    state.accountFormName = '';
    state.accountFormId = '';
    state.accountFormError = '';
    state.error = '';
    render();
    requestAnimationFrame(() => $('#wsAccountDisplayName')?.focus());
  }
  function cancelAccountForm() {
    if (state.accountBusy) return;
    state.accountFormOpen = false;
    state.accountFormName = '';
    state.accountFormId = '';
    state.accountFormError = '';
    render();
  }
  function withWsAccountTimeout(task, timeoutMs = 12000) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('WS 账号创建超时。')), timeoutMs);
    });
    return Promise.race([Promise.resolve().then(task), timeout]).finally(() => clearTimeout(timer));
  }
  async function createWsAccountRecord(account) {
    let bridgeError = null;
    async function confirmNativeIndex(created) {
      if (typeof window.zhikeDesktop?.wsAccounts !== 'function') throw new Error('账号已保存到本机服务，桌面账号索引尚不可用；请刷新账号列表后重试。');
      const listed = await withWsAccountTimeout(() => window.zhikeDesktop.wsAccounts({ action: 'list' }), 12000);
      const indexed = (Array.isArray(listed?.accounts) ? listed.accounts : []).find(item => String(item?.id || '').toLowerCase() === String(created.id).toLowerCase());
      if (!indexed) throw new Error('账号已保存到本机服务，但桌面索引尚未同步；请刷新账号列表后重试。');
      return indexed;
    }
    // Prefer the native bridge because it also creates the isolated WebView2
    // profile index. A transient bridge/startup failure must not make the
    // account button appear broken while the loopback SQLite service is ready.
    if (typeof window.zhikeDesktop?.wsAccounts === 'function') {
      try {
        const result = await withWsAccountTimeout(() => window.zhikeDesktop.wsAccounts({ action: 'create', account }), 12000);
        if (result?.account?.id) return result.account;
        bridgeError = new Error('WS 账号创建没有返回有效账号。');
      } catch (error) {
        if (error?.code === 'WS_ACCOUNT_INDEX_WRITE_FAILED') throw error;
        bridgeError = error;
      }
    } else {
      bridgeError = new Error('桌面 WS 账号桥接暂未注入。');
    }
    // The bundled sidecar is the source of truth. This fallback covers the
    // short window in which the native bridge is reconnecting, and also makes
    // account creation usable after a renderer-only reload.
    try {
      const result = await api('/api/ws/accounts', {
        method: 'POST',
        timeout: 30000,
        body: JSON.stringify(account),
      }, { accountId: 'default' });
      if (result?.account?.id) return await confirmNativeIndex(result.account);
      throw new Error('本机账号服务没有返回有效账号。');
    } catch (apiError) {
      // A bridge can finish its local write just after the timeout. Read back
      // the account before reporting failure so the user never creates a
      // hidden duplicate or loses a successfully committed account.
      try {
        const listed = await api('/api/ws/accounts', { timeout: 10000 }, { accountId: 'default' });
        const existing = (Array.isArray(listed?.accounts) ? listed.accounts : [])
          .find(item => String(item?.id || '').toLowerCase() === String(account?.id || '').toLowerCase());
        if (existing?.id) return await confirmNativeIndex(existing);
      } catch {}
      const bridgeMessage = bridgeError?.message ? `（桌面桥接：${bridgeError.message}）` : '';
      throw new Error(`${apiError?.message || 'WS 账号创建失败。'}${bridgeMessage}`);
    }
  }
  function renderNewNumberLogin() {
    if (!monitorWorkspace || state.s5QaOffline) return '';
    if (newNumberLogin?.busy)
      return '<button type="button" class="btn small" data-ws-action="login-new-number" disabled>登录新号码</button><button type="button" class="btn small" data-ws-action="cancel-new-number">取消登录新号码</button>';
    const disabled = state.accountBusy || state.accountsLoading || state.accountPurposeBusy || state.busy.collector || state.groupMonitorLoginVisible;
    return `<button type="button" class="btn small" data-ws-action="login-new-number" ${disabled ? 'disabled' : ''}>${newNumberLogin ? '重试登录新号码' : '登录新号码'}</button>`;
  }
  async function loginNewNumber() {
    if (!monitorWorkspace || !ownsWorkspace() || state.s5QaOffline || state.accountBusy || state.accountsLoading
        || state.accountPurposeBusy || state.busy.collector || state.groupMonitorLoginVisible || newNumberLogin?.busy) return;
    if (!newNumberLogin) {
      const id = 'ws-' + crypto.randomUUID();
      const now = new Date();
      const time = now.toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
      newNumberLogin = { id, displayName:`专用 WS ${time} · ${id.slice(-4)}`, busy:false };
    }
    return createAccount(newNumberLogin);
  }
  async function createAccount(login = null) {
    if (state.accountBusy || state.accountPurposeBusy || newNumberLogin?.busy) return;
    const initialPresentation = state.accountPresentationGeneration;
    const originView = state.wsWorkspaceView;
    const ownsLogin = () => !login || (newNumberLogin === login && ownsWorkspace());
    const displayName = login ? login.displayName : text(state.accountFormName || $('#wsAccountDisplayName')?.value);
    if (!displayName) {
      state.accountFormError = '请输入本机显示名称。';
      render();
      requestAnimationFrame(() => $('#wsAccountDisplayName')?.focus());
      return;
    }
    if (displayName.length > 80) {
      state.accountFormError = '显示名称最多 80 个字符。';
      render();
      requestAnimationFrame(() => $('#wsAccountDisplayName')?.focus());
      return;
    }
    if (login) login.busy = true;
    else state.accountBusy = true;
    render();
    try {
      // A lost response may follow a committed account. Explicit form retries
      // reuse the same identity instead of producing another account/profile.
      const id = login?.id || state.accountFormId || (state.accountFormId = `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
      const purpose = modulePurpose;
      const saved = login && state.accounts.find(account => String(account.id) === id);
      const result = { account: saved || await createWsAccountRecord({ id, displayName, purpose, provider: 'WhatsApp Web', origin: 'https://web.whatsapp.com', status: '未连接' }) };
      if (String(result.account?.id) !== id || accountPurpose(result.account) !== purpose) throw new Error('桌面端没有返回本次创建的账号。');
      const accounts = new Map(state.accounts.map(item => [String(item.id), item]));
      accounts.set(String(result.account.id), result.account);
      state.accounts = [...accounts.values()];
      state.accountListAdditions?.set(id, result.account);
      if (!ownsLogin()) return;
      if (login && state.accountPresentationGeneration !== initialPresentation) { newNumberLogin = null; return; }
      state.accountFormOpen = false;
      state.accountFormName = '';
      state.accountFormId = '';
      state.accountFormError = '';
      if (!monitorWorkspace && !login) {
        if (originView === 'chat') rememberForegroundAccount(id);
        if (originView === 'collection' && state.wsWorkspaceView === originView && !window.customElements?.get('zhike-inline-archive')) {
          await wsBridge('board-account-added', { accountId: id });
        }
        toast('账号已保存。需要登录时，请在前台聊天或后台自动采集选择该账号。');
        return;
      }
      const switched = await switchAccount(result.account.id, login);
      if (!ownsLogin()) return;
      if (!switched) {
        state.accountFormError = '账号已创建，但当前窗口切换失败；请从账号列表重新选择。';
        toast(state.accountFormError, 'x');
        return;
      }
      state.wsWorkspaceView = monitorWorkspace ? 'group-monitor' : 'chat';
      writeWsWorkspaceState(state.wsWorkspaceView, state.wsWorkspaceNavCollapsed);
      render();
      if (monitorWorkspace) void groupExclusionAction('refresh');
      else if (state.active) void restoreOrdinaryChat().catch(() => {});
      if (login) {
        if (String(state.activeAccountId) !== id) return;
        const opened = await collectorAction('open-collector');
        if (opened && !opened.error && opened.ok !== false && ownsLogin()) newNumberLogin = null;
        return;
      }
      toast(state.s5QaOffline ? '账号已添加。' : monitorWorkspace ? '已添加群组监测账号，请在群进出监测页面扫码。' : '已添加普通账号，请在前台聊天扫码。');
    } catch (error) {
      if (!ownsLogin()) return;
      state.accountFormError = error.message || 'WS 账号创建失败。';
      toast(state.accountFormError, 'x');
    } finally {
      if (login) login.busy = false;
      else state.accountBusy = false;
      render();
    }
  }
  async function switchAccount(accountId, login = null) {
    if (newNumberLogin !== login) newNumberLogin = null;
    if (state.accountPurposeBusy) return false;
    const id = text(accountId) || 'default';
    if (id === String(state.activeAccountId)) return true;
    if (!state.accounts.some(item => String(item.id) === id)) return false;
    const previous = state.activeAccountId;
    const previousView = state.wsWorkspaceView;
    const sequence = ++state.accountLoadSequence;
    const ownsSwitch = () => sequence === state.accountLoadSequence;
    // Capture the old native context before replacing the UI projection.
    // Clear old account data synchronously even when native pause is pending.
    const pausingCapture = pauseVisibleIncrementalCapture();
    void cancelAllAiWork();
    state.accountBusy = true;
    const hidingLogin = state.groupMonitorLoginVisible ? wsBridge('hide', { accountId: previous }).catch(() => {}) : null;
    resetAccountPresentation(id);
    writeStoredAccountId(id); render();
    try {
      await pausingCapture;
      if (hidingLogin) await hidingLogin;
      if (!ownsSwitch()) return false;
      if (monitorWorkspace) {
        if (!state.s5QaOffline) {
          const status = await wsBridge('status', captureContext(''));
          if (!ownsSwitch()) return false;
          updateAccountStatus(status);
        }
        await loadGroupMonitor({ silent: true });
        if (!ownsSwitch()) return false;
        if (state.wsWorkspaceView === 'members') await loadGroupMembers(captureContext(''));
      } else {
        if (state.active && previousView === 'chat') await restoreOrdinaryChat();
        if (!ownsSwitch()) return false;
        await loadConversations();
      }
      if (!ownsSwitch()) return false;
      state.error = '';
      restartBackgroundPolling();
      if (monitorWorkspace && state.wsWorkspaceView === 'group-monitor') void groupExclusionAction('refresh');
      if (!monitorWorkspace && state.backgroundActive) void refreshCollectionSummary({ background: true });
      return true;
    } catch (error) {
      if (!ownsSwitch()) return false;
      resetAccountPresentation(previous);
      state.wsWorkspaceView = previousView;
      writeWsWorkspaceState(state.wsWorkspaceView, state.wsWorkspaceNavCollapsed);
      restartBackgroundPolling();
      writeStoredAccountId(previous);
      state.error = error.message || 'WS 账号切换失败，已恢复原账号。';
      try {
        if (monitorWorkspace && previous) {
          if (!state.s5QaOffline) {
            const status = await wsBridge('status', captureContext(''));
            if (!ownsSwitch()) return false;
            updateAccountStatus(status);
          }
          await loadGroupMonitor({ silent: true });
          if (!ownsSwitch()) return false;
          if (state.wsWorkspaceView === 'members') await loadGroupMembers(captureContext(''));
        } else if (previous) {
          if (state.active && previousView === 'chat') await restoreOrdinaryChat().catch(() => {});
          if (!ownsSwitch()) return false;
          await loadConversations();
        }
      } catch (restoreError) {
        if (!ownsSwitch()) return false;
        throw restoreError;
      }
      return false;
    } finally {
      if (ownsSwitch()) {
        state.accountBusy = false;
        render();
        if (monitorWorkspace) queueAutomaticGroupDiscovery();
      }
    }
  }

  async function changeSelectedAccountPurpose() {
    const account = activeAccount();
    if (!account || state.accountBusy || state.accountsLoading || state.accountPurposeBusy || state.wsWorkspaceView !== 'accounts') return;
    const purpose = accountPurpose(account) === GROUP_MONITOR_PURPOSE ? 'ordinary' : GROUP_MONITOR_PURPOSE;
    if (!confirm(`将 ${accountDisplayName(account)} 改为${accountPurposeLabel({ purpose })}账号？当前会话会停止，已保存数据和本机登录资料会保留。群组监测需要手动重新启用。`)) return;
    const accountId = String(account.id);
    state.accountPurposeBusy = true;
    state.error = '';
    ++state.accountLoadSequence;
    void cancelAllAiWork();
    render();
    try {
      const result = await window.zhikeDesktop?.wsAccounts?.({ action: 'set-purpose', accountId, purpose });
      if (String(result?.account?.id) !== accountId || result.account.purpose !== purpose) throw new Error('桌面端未确认用途变更。');
      state.accounts = state.accounts.filter(item => String(item.id) !== accountId);
      for (const controller of controllers.values()) if (controller.modulePurpose === purpose) controller.acceptConvertedAccount(result.account);
      const next = state.accounts.find(item => String(item.id) === defaultAccountId) || state.accounts[0];
      resetAccountPresentation(next?.id || '');
      writeStoredAccountId(state.activeAccountId);
      setStatus('未连接');
      restartBackgroundPolling();
      toast(`已改为${accountPurposeLabel(result.account)}账号，原会话已停止。请到对应工作台选择此账号。`);
    } catch (error) {
      await loadAccounts();
      state.error = error.message || '账号用途切换失败。';
      toast(state.error, 'x');
    } finally {
      state.accountPurposeBusy = false;
      render();
    }
  }

  function acceptConvertedAccount(account) {
    if (!ownsWorkspace()) { accountListStale = true; return; }
    const id = String(account.id);
    // The native reply contains the committed account record. Preserve it if
    // a roster request started before the conversion, without changing the
    // current selection, its generation, or any session lifecycle.
    state.accountListAdditions?.set(id, account);
    if (state.accounts.some(item => String(item.id) === id)) return;
    state.accounts = [...state.accounts, account];
    render({ skipNativeResize: true });
  }

  function resetAccountPresentation(accountId) {
    if (String(accountId || '') !== String(state.activeAccountId)) void pauseVisibleIncrementalCapture();
    clearTimeout(automaticVerificationTimer);
    dedicatedLoginIntent = null;
    ++state.accountPresentationGeneration;
    groupDiscoveryReadinessCheck = null;
    resetGroupDiscovery({ retryOnReturn: true });
    state.collectorActionSequence = Number(state.collectorActionSequence || 0) + 1;
    // Clear only the account-scoped UI projection. Persisted tasks, leases,
    // providers and native chat instances are owned by their existing services.
    const id = String(accountId || '');
    groupMonitorNativeSignature = '';
    state.groupMonitorLoginVisible = false;
    lastResizeBounds = '';
    lastResizeGeometry = null;
    state.collectionRefreshing = false;
    state.collectionRefreshQueued = false;
    state.readHistoryAutoStarted = false;
    state.previewAnalysisSignatures.clear();
    state.analysisRefreshPending.clear();
    state.listSyncBusy = false;
    state.visibleConversationFingerprint = '';
    state.aiBackgroundError = '';
    clearTimeout(settingsSaveTimer); settingsSaveTimer = undefined; ++settingsSaveSequence;
    state.busy.import = false; state.busy.connection = false; state.busy.reply = false; state.busy.capture = false; state.busy.readHistory = false; state.busy.collector = false; state.aiBusy = false; state.translationBusy.clear();
    leaveCustomerOperation();
    cancelFollowupPreparation();
    state.activeAccountId = id;
    visibleCaptureRequest = null;
    pendingVisibleSelection = null;
    ordinaryPresentationAccount = '';
    state.wsStatus = state.s5QaOffline ? S5_QA_OFFLINE_LABEL : '未连接';
    state.wsDetail = '';
    state.lastLoadedAt = '';
    state.collectionRun = null; state.followupAlerts = []; state.readHistorySkipped = [];
    state.aiQueueStats = { queued: 0, running: 0, retryable: 0, completed: 0, failed: 0, deadLetter: 0, retryCount: 0, total: 0 };
    state.summaryLoaded = { collection: false, followups: false, ai: false };
    state.groupMonitor = createGroupMonitorState(id);
    state.groupCatalog = [];
    state.groupMembers = { accountId: id, rows: [], enabled: null, error: '' };
    state.currentConversationId = '';
    state.conversationSelectionManual = false;
    state.conversationWindowStart = 0;
    state.conversations = []; state.discoveredConversations = []; state.discoveredGroupConversations = []; state.messages = []; state.historyCoverage = { loaded: 0, total: 0, complete: false }; state.analysis = null; state.analysisMeta = null; state.replies = [];
    state.hotProfile = null; state.hotProfileError = ''; state.hotProfileBusy = false;
    state.hotProfileEdits = Object.create(null); state.hotProfileColorDraft = '';
    state.archive = null; state.archiveError = ''; state.crmSyncStatus = ''; state.analysisEligibility = null;
    state.broadcast = { selectedIds: new Set(), originalText: '', translatedText: '', targetLanguage: '', caption: '', attachments: [], uploading: false, plan: null, loading: false, error: '', lastBatchId: '' };
    state.export = { running: false, includeMedia: true, error: '', lastFileName: '' };
  }

  function toast(message, icon = 'check') { getHost()?.toast?.(message, icon); }
  function activeConversation() { return state.conversations.find(item => String(item.id) === String(state.currentConversationId)) || null; }
  function leaveCustomerOperation() {
    const operation = state.busy.customer;
    if (!operation) return;
    operation.ownsView = false;
    if (!operation.writing) state.busy.customer = false;
  }
  function ownsCustomerOperation(operation, context) {
    return state.busy.customer === operation && operation.ownsView && contextCurrent(context)
      && ownsWorkspace() && state.wsWorkspaceView === 'chat';
  }
  function cancelFollowupPreparation() {
    if (!state.busy.followup?.writing) state.busy.followup = false;
  }
  function selectLocalConversation(conversationId) {
    if (state.currentConversationId !== conversationId) {
      leaveCustomerOperation();
      cancelFollowupPreparation();
    }
    state.currentConversationId = conversationId;
  }
  function broadcastCandidates() {
    return (Array.isArray(state.conversations) ? state.conversations : [])
      .filter(item => explicitConversationType(item) === 'direct' && Number(item.unreadCount || 0) === 0)
      .slice(0, 50);
  }
  function broadcastSelectedRows() {
    const allowed = new Set(broadcastCandidates().map(item => String(item.id)));
    return [...(state.broadcast?.selectedIds || [])]
      .filter(id => allowed.has(String(id)))
      .map(id => state.conversations.find(item => String(item.id) === String(id)))
      .filter(Boolean);
  }
  function broadcastIdempotencyKey(payload = {}) {
    // The server also checks a canonical content hash: a renderer hash collision
    // must reject conflicting content, never recover an unrelated old plan.
    const canonical = {
      accountId: text(payload.accountId),
      conversationIds: [...new Set((payload.conversationIds || []).map(String))].sort(),
      originalText: text(payload.originalText), translatedText: text(payload.translatedText),
      targetLanguage: text(payload.targetLanguage), caption: text(payload.caption),
      payloadKind: text(payload.payloadKind),
      attachments: (payload.attachments || []).map((item, index) => ({
        mediaId: text(item.mediaId || item.id), orderNo: index,
        fileName: text(item.fileName), mimeType: text(item.mimeType), sizeBytes: Number(item.sizeBytes || 0),
      })),
    };
    return 'ws-broadcast-v2:' + canonical.accountId + ':' + stableHash(JSON.stringify(canonical));
  }
  function broadcastPlanRows() {
    return Array.isArray(state.broadcast?.plan?.items) ? state.broadcast.plan.items : [];
  }
  function broadcastAttachmentKind(attachment) {
    const mime = text(attachment?.mimeType || attachment?.type).toLocaleLowerCase();
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'document';
  }
  function broadcastPayloadKind(attachments) {
    const rows = Array.isArray(attachments) ? attachments : [];
    if (!rows.length) return 'text';
    const kinds = [...new Set(rows.map(broadcastAttachmentKind))];
    return kinds.length === 1 ? kinds[0] : 'media';
  }
  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      if (!file || typeof FileReader !== 'function') { reject(new Error('当前环境不支持读取附件。')); return; }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('附件读取失败，未加入发送队列。'));
      reader.onload = () => {
        const value = String(reader.result || '');
        const comma = value.indexOf(',');
        resolve(comma >= 0 ? value.slice(comma + 1) : value);
      };
      reader.readAsDataURL(file);
    });
  }
  async function addBroadcastFiles(fileList) {
    const b = state.broadcast;
    const files = [...(fileList || [])];
    if (!files.length) return;
    if (files.length + (Array.isArray(b.attachments) ? b.attachments.length : 0) > 10) {
      toast('单次群发最多添加 10 个附件。', 'x');
      return;
    }
    const context = captureContext('');
    b.uploading = true;
    b.error = '';
    render();
    try {
      for (const file of files) {
        assertContext(context);
        const size = Number(file?.size || 0);
        if (!size || size > 24 * 1024 * 1024) throw new Error(`附件“${text(file?.name) || '未命名'}”超过 24 MB，未加入队列。`);
        const dataBase64 = await readFileAsBase64(file);
        assertContext(context);
        const uploaded = await api('/api/ws/media', {
          method: 'POST',
          timeout: 120000,
          body: JSON.stringify({ accountId: state.activeAccountId, fileName: text(file.name) || 'attachment', mimeType: text(file.type) || 'application/octet-stream', dataBase64 }),
        }, context);
        assertContext(context);
        const media = uploaded?.media || uploaded || {};
        const mediaId = text(media.mediaId || media.id);
        if (!mediaId) throw new Error('本机媒体服务没有返回媒体编号，附件未加入队列。');
        b.attachments.push({
          id: `attachment-${Date.now().toString(36)}-${stableHash(`${mediaId}:${file.name}`)}`,
          mediaId,
          fileName: text(media.fileName || file.name) || 'attachment',
          mimeType: text(media.mimeType || file.type) || 'application/octet-stream',
          sizeBytes: Number(media.sizeBytes || size),
          size,
          payloadKind: broadcastAttachmentKind(media),
        });
      }
      toast(`已加入 ${files.length} 个附件，创建群发计划后仍需逐条确认发送。`);
    } catch (error) {
      if (contextCurrent(context)) { b.error = error.message || '附件上传失败。'; toast(b.error, 'x'); }
    } finally {
      if (contextCurrent(context)) { b.uploading = false; render(); }
    }
  }
  function removeBroadcastAttachment(id) {
    const key = text(id);
    state.broadcast.attachments = (Array.isArray(state.broadcast.attachments) ? state.broadcast.attachments : []).filter(item => String(item.id || item.mediaId) !== key && String(item.mediaId) !== key);
    state.broadcast.error = '';
    render();
  }
  async function exportAllWsData() {
    const exportState = state.export || (state.export = { running: false, includeMedia: true, error: '', lastFileName: '' });
    if (exportState.running) return;
    const context = captureContext('');
    exportState.running = true;
    exportState.error = '';
    render();
    try {
      const query = new URLSearchParams({ accountId: String(state.activeAccountId || 'default'), includeMedia: exportState.includeMedia === false ? '0' : '1' });
      const response = await fetch(`/api/ws/export?${query.toString()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`导出失败（${response.status}）。`);
      const blob = await response.blob();
      assertContext(context);
      const fileName = `zhike-ws-${state.activeAccountId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = fileName; anchor.rel = 'noopener'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      exportState.lastFileName = fileName;
      toast('WS 客户、联系人、群组、消息和分析数据已开始下载。');
    } catch (error) {
      if (contextCurrent(context)) { exportState.error = error.message || '导出失败。'; toast(exportState.error, 'x'); }
    } finally {
      if (contextCurrent(context)) { exportState.running = false; render(); }
    }
  }
  function stableHash(value) { return core.stableHash(value); }
  function explicitConversationType(conversation) { return core.conversationType?.(conversation) || 'unknown'; }
  function isExplicitGroupConversation(conversation) { return core.isGroupConversation?.(conversation) === true; }
  function isAutomaticDirectConversation(conversation) { return explicitConversationType(conversation) === 'direct'; }
  function isAutomaticCollectibleConversation(conversation) {
    return isAutomaticDirectConversation(conversation);
  }
  function isNativeManagedConversation(conversation) {
    const data = conversation?.data || {};
    const source = text(data.source || data.discovery || conversation?.source).toLocaleLowerCase();
    return /(?:ws-webview2|ws-list|visible-page|native)/.test(source)
      || Number(data.directionCaptureVersion || data.directionVersion || 0) > 0
      || Boolean(data.historyFingerprint || data.lastMessageFingerprint);
  }
  function canManuallyProcessConversation(conversation) {
    if (!conversation || isExplicitGroupConversation(conversation)) return false;
    return isAutomaticCollectibleConversation(conversation) || !isNativeManagedConversation(conversation);
  }
  function ordinaryGroupExclusionMessage(action = '采集、AI 分析或跟进提醒') {
    return `普通 WS 的${action}仅适用于一对一会话。请在专用 WS 中管理群成员。`;
  }
  function personalConversationRows(rows) {
    return (Array.isArray(rows) ? rows : []).filter(row => !isExplicitGroupConversation(row));
  }
  function fullHistorySourceFingerprint(conversation) {
    const data = conversation?.data || {};
    const collected = text(data.historyFingerprint);
    const latest = text(data.lastMessageFingerprint);
    // Direction v4 is confirmed only when every final-history bubble has a
    // resolved sender side. Older histories remain readable but cannot drive
    // AI/CRM automation until the native collector safely recollects them.
    return isAutomaticCollectibleConversation(conversation) && data.historyLoaded === true && Number(data.directionVersion || 0) >= 4 && collected && latest && collected === latest ? collected : '';
  }
  function isNavigationConversationPreview(conversation) {
    const data = conversation?.data || {};
    if (data.navigationOnly === true || ['navigation', 'sidebar-navigation'].includes(text(data.rowType || data.kind).toLocaleLowerCase())) return true;
    const previewOnly = data.previewOnly === true || text(data.lastMessageSource) === 'ws-list-preview' || text(data.source) === 'ws-list-discovery' || text(data.discovery) === 'visible-page';
    if (!previewOnly) return false;
    const navigationLabel = /^(?:已?归档|全部|所有|未读|特别关注|群组|社区|状态|频道|收藏|archived?|all|unread|groups?|communities?|status)(?:\d+)?$/i;
    return [conversation?.title, conversation?.externalId, data.displayName]
      .map(value => text(value).replace(/[\s：:·•()（）\[\]【】_-]+/g, ''))
      .some(value => navigationLabel.test(value));
  }
  function isLegacyConversationPreview(conversation) {
    const data = conversation?.data || {};
    return data.previewOnly === true || text(data.lastMessageSource) === 'ws-list-preview' || text(data.source) === 'ws-list-discovery' || text(data.discovery) === 'visible-page';
  }
  function preferredInitialConversation(conversations) {
    const rows = Array.isArray(conversations) ? conversations.filter(Boolean) : [];
    return rows.find(item => Boolean(fullHistorySourceFingerprint(item))) || rows.find(item => !isNavigationConversationPreview(item)) || null;
  }
  function resolveInitialConversationId(conversations, currentConversationId, manuallySelected) {
    const rows = Array.isArray(conversations) ? conversations.filter(Boolean) : [];
    const current = rows.find(item => String(item.id) === String(currentConversationId || '')) || null;
    if (manuallySelected && current) return String(current.id);
    const preferred = preferredInitialConversation(rows);
    if (!current) return preferred ? String(preferred.id) : '';
    if (fullHistorySourceFingerprint(current)) return String(current.id);
    if (isLegacyConversationPreview(current)) return preferred ? String(preferred.id) : '';
    return String(current.id);
  }
  function reconcilePersonalConversationSelection() {
    const currentId = String(state.currentConversationId || '');
    if (!currentId || state.conversations.some(item => String(item.id) === currentId)) return currentId;
    selectLocalConversation(resolveInitialConversationId(state.conversations, '', false));
    state.conversationSelectionManual = false;
    state.messages = [];
    state.historyCoverage = { loaded: 0, total: 0, complete: false };
    state.analysis = null;
    state.analysisMeta = null;
    state.archive = null;
    state.archiveError = '';
    state.replies = [];
    return String(state.currentConversationId || '');
  }
  function preserveHistoryCollectionState(conversation) {
    const data = conversation?.data || {};
    return data.historyLoaded === true || data.historyStale === true;
  }
  function visibleConversationFingerprint(items) {
    const rows = (Array.isArray(items) ? items : []).map(item => [
      text(item?.externalId || ''),
      text(item?.title || ''),
      text(item?.preview || '').slice(0, 400),
      Number(item?.unreadCount || 0),
    ]).sort((left, right) => left[0].localeCompare(right[0]));
    return stableHash(JSON.stringify(rows));
  }
  function translationBusyKey(messageId, context = captureContext()) { return `${context.accountId}:${context.conversationId || state.currentConversationId}:${String(messageId)}`; }
  async function loadAllConversationMessages(conversationId, context = captureContext(conversationId), backgroundConversation = null) {
    const encoded = encodeURIComponent(String(conversationId || ''));
    if (!encoded) return { messages: [], total: 0, loaded: 0, complete: false };
    const rows = [];
    let offset = 0;
    let total = null;
    let pageCount = 0;
    while (pageCount < 100) {
      assertContext(context);
      const result = await api(`/api/ws/messages?conversationId=${encoded}&limit=1000&offset=${offset}`, {}, context);
      assertContext(context);
      const page = Array.isArray(result?.messages) ? result.messages : [];
      rows.push(...page);
      if (total == null && Number.isFinite(Number(result?.total))) total = Math.max(0, Number(result.total));
      pageCount += 1;
      if (!page.length || result?.hasMore === false || (total != null && rows.length >= total)) break;
      offset += page.length;
    }
    const allMessages = core.dedupeMessages(rows);
    const conversation = backgroundConversation || state.conversations.find(item => String(item.id) === String(conversationId));
    const currentHistoryFingerprint = fullHistorySourceFingerprint(conversation);
    const messages = conversation?.data?.historyLoaded === true ? allMessages.filter(item => item.data?.previewOnly !== true && item.data?.source !== 'ws-list-preview') : allMessages;
    const databaseComplete = total != null ? allMessages.length >= total : pageCount < 100;
    return { messages, total: messages.length, loaded: messages.length, databaseComplete, complete: databaseComplete && Boolean(currentHistoryFingerprint), sourceFingerprint: currentHistoryFingerprint };
  }
  function blankDraft() {
    return {
      captureText: '',
      captureSenderDirections: {},
      captureImport: null,
      customerName: '',
      customerPhone: '',
      customerCountry: '',
      customerLanguage: '',
      customerProduct: '',
      customerBudget: '',
      customerStage: '',
      customerIntent: '',
      customerTags: '',
      customerNote: '',
      followupNote: '',
      nextFollow: '',
      replyInput: '',
      replyPreview: '',
      replyPreviewSource: '',
      replyPreviewLanguage: '',
      replyError: '',
      replyOperationId: '',
    };
  }
  function currentDraft() {
    const key = `${state.activeAccountId || 'default'}:${String(state.currentConversationId || '__new__')}`;
    if (!state.drafts.has(key)) state.drafts.set(key, blankDraft());
    return state.drafts.get(key);
  }
  const HOT_PROFILE_LABELS = Object.freeze({
    preferred_name: '客户姓名或称呼',
    age: '客户年龄',
    gender: '客户性别',
    occupation: '职业及工作情况',
    city: '所在城市',
    work_context: '工作背景',
    is_investor: '是否为股民',
    investment_years: '股龄 / 投资经验',
    holdings: '当前持仓情况',
    investment_habits: '投资习惯',
    investment_preferences: '投资偏好',
    family_context: '家庭状况',
    life_interests: '生活兴趣',
    future_plans: '未来规划',
  });
  const HOT_PROFILE_STATE_LABELS = Object.freeze({ known: '已了解', missing: '待了解', pending: '待确认', declined: '客户暂不愿透露' });
  const HOT_PROFILE_COLORS = Object.freeze({ green: '资料完整', blue: '正常维护', amber: '重点了解', red: '优先跟进', gray: '暂缓打扰' });
  function hotProfileFieldValue(value) {
    if (Array.isArray(value)) return value.join('、');
    if (value === true) return '是';
    if (value === false) return '否';
    return text(value);
  }
  function hotProfileProfileFields(profile) {
    const fields = profile?.fields && typeof profile.fields === 'object' ? profile.fields : {};
    const keys = Array.isArray(hotProfileCore.PROFILE_FIELDS) && hotProfileCore.PROFILE_FIELDS.length ? hotProfileCore.PROFILE_FIELDS : Object.keys(HOT_PROFILE_LABELS);
    return keys.map(field => ({ field, ...(fields[field] || { field, value: null, state: 'missing', confidence: 0, evidence: [], manualLocked: false }) }));
  }
  function hotProfileDerived(profile) {
    const fields = Object.fromEntries(hotProfileProfileFields(profile).map(item => [item.field, item]));
    const missingFields = hotProfileProfileFields(profile).filter(item => item.state !== 'known' && item.state !== 'declined').map(item => item.field);
    const persistedTopics = Array.isArray(profile?.nextTopics) ? profile.nextTopics.map(text).filter(Boolean).slice(0, 3) : [];
    const nextTopics = persistedTopics.length ? persistedTopics : (hotProfileCore.deriveNextTopics?.({ profile: fields, missingFields, naturalNextTopics: state.analysis?.naturalNextTopics }) || missingFields.slice(0, 3));
    const messages = Array.isArray(state.messages) ? state.messages : [];
    const lastInbound = messages.filter(item => item.direction !== 'send').at(-1)?.createdAt || '';
    const lastOutbound = messages.filter(item => item.direction === 'send').at(-1)?.createdAt || '';
    const persistedNoReply = profile?.noReply && typeof profile.noReply === 'object' ? profile.noReply : null;
    const noReply = persistedNoReply?.noReply
      ? { reason: persistedNoReply.reason || '客户暂未回复，按冷却周期再跟进。', cooldown: true }
      : (hotProfileCore.assessNoReply?.({ lastInboundAt: lastInbound, lastOutboundAt: lastOutbound, followupCount: state.followupAlerts?.length || 0 }) || { reason: '可在自然话题中适度跟进。', cooldown: false });
    return { fields, missingFields, nextTopics, noReply, progress: text(profile?.conversationProgress), summary: text(profile?.profileSummary), temperature: text(profile?.customerTemperature), tags: Array.isArray(profile?.tags) ? profile.tags.map(text).filter(Boolean).slice(0, 8) : [] };
  }
  function hotProfileEditValue(item) {
    if (Object.hasOwn(state.hotProfileEdits, item.field)) return state.hotProfileEdits[item.field];
    return hotProfileFieldValue(item.value);
  }
  function hotProfileEvidence(item) {
    const evidence = Array.isArray(item.evidence) ? item.evidence : [];
    const latest = evidence.at(-1);
    return text(latest?.text || latest?.evidence || '') || '尚未记录可核验聊天依据';
  }
  function renderHotProfile() {
    const profile = state.hotProfile;
    if (!profile) return `<section class="ws-card ws-hot-profile-card" data-assist-section="profile"><div class="ws-card-heading"><div><strong>热聊客户档案</strong><span>从自然聊天逐步补齐，不连续盘问客户</span></div><button class="btn small" data-ws-action="refresh-hot-profile">刷新</button></div><div class="ws-empty">当前会话还没有热聊档案。完成一次 AI 分析或点击刷新后，会显示已了解、待确认和待了解内容。</div>${state.hotProfileError ? `<p class="ws-error-line">${esc(state.hotProfileError)}</p>` : ''}</section>`;
    const derived = hotProfileDerived(profile);
    const color = HOT_PROFILE_COLORS[state.hotProfileColorDraft] ? state.hotProfileColorDraft : (HOT_PROFILE_COLORS[profile.statusColor] ? profile.statusColor : 'gray');
    const colorOptions = Object.entries(HOT_PROFILE_COLORS).map(([value, label]) => `<option value="${value}" ${value === color ? 'selected' : ''}>${label}</option>`).join('');
    const fields = hotProfileProfileFields(profile).map(item => {
      const stateLabel = HOT_PROFILE_STATE_LABELS[item.state] || item.state || '待了解';
      const locked = Boolean(item.manualLocked);
      const value = hotProfileEditValue(item);
      return `<div class="ws-hot-profile-field" data-state="${esc(item.state || 'missing')}">
        <div class="ws-hot-profile-field-head"><strong>${esc(HOT_PROFILE_LABELS[item.field] || item.field)}</strong><span class="ws-hot-profile-state state-${esc(item.state || 'missing')}">${esc(stateLabel)}</span></div>
        <input class="ws-hot-profile-input" data-hot-profile-field="${esc(item.field)}" value="${esc(value)}" placeholder="${item.state === 'declined' ? '客户暂不愿透露' : '聊天中自然了解后再补充'}" ${locked ? 'aria-readonly="true" readonly' : ''}>
        <small class="ws-hot-profile-evidence">${esc(hotProfileEvidence(item))}${locked ? ' · 已锁定' : ''}</small>
        <div class="ws-hot-profile-actions"><button class="btn small" data-ws-action="confirm-hot-profile" data-field="${esc(item.field)}">确认</button><button class="btn small ${locked ? 'danger' : ''}" data-ws-action="lock-hot-profile" data-field="${esc(item.field)}" data-locked="${locked ? 'true' : 'false'}">${locked ? '解除锁定' : '确认并锁定'}</button></div>
      </div>`;
    }).join('');
    const topics = derived.nextTopics.map(field => `<span class="ws-hot-profile-topic">${esc(HOT_PROFILE_LABELS[field] || field)}</span>`).join('');
    const missing = derived.missingFields.length ? derived.missingFields.map(field => HOT_PROFILE_LABELS[field] || field).slice(0, 5).join('、') : '核心资料已基本完整';
    return `<section class="ws-card ws-hot-profile-card" data-assist-section="profile" data-color="${esc(color)}">
      <div class="ws-card-heading"><div><strong>热聊客户档案</strong><span>已完成 ${Number(profile.completeness || 0)}% · 只补空字段，冲突保留原值并记录证据</span></div><button class="btn small" data-ws-action="refresh-hot-profile" ${state.hotProfileBusy ? 'disabled' : ''}>${state.hotProfileBusy ? '刷新中…' : '刷新'}</button></div>
      <div class="ws-hot-profile-toolbar"><label>客户状态<select id="wsHotProfileColor" data-hot-profile-color>${colorOptions}</select></label><span class="ws-hot-profile-status status-${esc(color)}">${esc(HOT_PROFILE_COLORS[color])}</span><button class="btn small" data-ws-action="save-hot-profile-color">保存标记</button></div>
      <div class="ws-hot-profile-progress"><span style="width:${Math.max(0, Math.min(100, Number(profile.completeness) || 0))}%"></span></div>
      <div class="ws-hot-profile-overview"><span class="ws-hot-profile-missing">待了解：${esc(missing)}</span>${derived.progress ? `<span>沟通进度：${esc(derived.progress)}</span>` : ''}${derived.temperature ? `<span>客户温度：${esc(derived.temperature)}</span>` : ''}${derived.summary ? `<span>AI 摘要：${esc(derived.summary)}</span>` : ''}<span class="${derived.noReply.cooldown ? 'is-warning' : ''}">${esc(derived.noReply.reason)}</span>${derived.tags.length ? `<span>标签：${esc(derived.tags.join('、'))}</span>` : ''}</div>
      ${topics ? `<div class="ws-hot-profile-topics"><strong>下一步自然话题</strong><div>${topics}</div></div>` : ''}
      <div class="ws-hot-profile-fields">${fields}</div>
      ${state.hotProfileError ? `<p class="ws-error-line">${esc(state.hotProfileError)}</p>` : ''}
    </section>`;
  }
  function renderDataArchiveSummary() {
    const archive = state.archive;
    if (!state.currentConversationId) return '<section class="ws-card ws-data-archive-card zk-surface zk-surface--accent" data-assist-section="profile"><div class="ws-card-heading"><div><strong>统一数据档案</strong><span>客户主档与 WS 关联记录</span></div></div><div class="ws-empty">在前台聊天选择会话后，可查看关联客户档案。</div></section>';
    if (!archive) return '<section class="ws-card ws-data-archive-card zk-surface zk-surface--accent" data-assist-section="profile"><div class="ws-card-heading"><div><strong>统一数据档案</strong><span>正在读取客户主档与 WS 关联记录…</span></div></div><div class="ws-empty">档案库连接中…</div></section>';
    if (!archive.matched || !archive.customer) return `<section class="ws-card ws-data-archive-card zk-surface zk-surface--accent" data-assist-section="profile"><div class="ws-card-heading"><div><strong>统一数据档案</strong><span>当前会话暂未匹配客户主档</span></div></div><div class="ws-empty">${esc(archive.match?.kind === 'ambiguous' ? '检测到多个候选客户，已保留原档案并等待人工确认。' : '未找到现有客户档案；不会自动新增客户。')}</div>${state.archiveError ? `<p class="ws-error-line">${esc(state.archiveError)}</p>` : ''}</section>`;
    const customer = archive.customer || {};
    const records = archive.records || {};
    const ws = archive.ws || {};
    const conversation = archive.conversation;
    const personalIdentity = String(archive.accountId) === String(state.activeAccountId)
      && String(conversation?.accountId) === String(state.activeAccountId)
      && String(conversation?.id || '') === String(state.currentConversationId)
      && explicitConversationType(conversation) === 'direct';
    const avatar = personalIdentity ? businessPages?.renderPersonAvatar?.({
      name: customer.name, size: 'detail', vip: Boolean(text(customer.vipNumber)),
    }) || '' : '';
    const count = key => Number(Array.isArray(records[key]) ? records[key].length : 0);
    return `<section class="ws-card ws-data-archive-card zk-surface zk-surface--accent" data-assist-section="profile"><div class="ws-card-heading"><div><strong>统一数据档案</strong><span>客户主档、业务记录与 WS 原文已连接</span></div><span class="ws-profile-status">${esc(customer.deleted ? '已归档' : '已关联')}</span></div><div class="ws-person-identity">${avatar}<div class="ws-person-copy"><strong title="${esc(customer.name || customer.phone || '未命名客户')}">${esc(customer.name || customer.phone || '未命名客户')}</strong><small>${esc(customer.phone || customer.rawPhone || '未登记号码')} · 登记 ${esc(customer.registered || '未记录')}</small></div></div>${personalIdentity ? businessPages?.renderAvatarAvailability?.() || '' : ''}<div class="ws-data-archive-stats"><span>消息索引 <b>${Number(ws.messageTotal || ws.messages?.length || 0).toLocaleString()}</b></span><span>跟票 <b>${count('tickets')}</b></span><span>报名 <b>${count('registrations')}</b></span><span>入金 <b>${count('deposits')}</b></span><span>跟进 <b>${count('followups') + count('tasks')}</b></span><span>群组事件 <b>${Number(ws.groupMembershipEvents?.length || 0)}</b></span></div><p class="ws-muted">消息索引可能包含已人工清理的标识，不代表仍有正文或完整聊天历史。档案库只读联动；AI 只补现有客户空字段，冲突和低置信度保留待确认。</p></section>`;
  }
  function seedDraftFromAnalysis() {
    if (state.customerQaWorkspace && state.analysis?.extractionMethod === 'local-explicit-v1') return;
    const draft = currentDraft();
    const analysis = state.analysis || {};
    const contact = analysis.contact || {};
    const current = activeConversation();
    if (!draft.customerName) draft.customerName = contact.name || current?.title || '';
    if (!draft.customerPhone) draft.customerPhone = contact.phone || '';
    if (!draft.customerCountry) draft.customerCountry = contact.country || analysis.country || '';
    if (!draft.customerLanguage) draft.customerLanguage = analysis.language || current?.language || '';
    if (!draft.customerProduct) draft.customerProduct = Array.isArray(analysis.productInterest) ? analysis.productInterest.join('、') : analysis.productInterest || '';
    if (!draft.customerBudget) draft.customerBudget = analysis.budget || '';
    if (!draft.customerStage) draft.customerStage = analysis.customerStage || '';
    if (!draft.customerIntent) draft.customerIntent = analysis.intent || '';
    if (!draft.customerTags) draft.customerTags = Array.isArray(analysis.tags) ? analysis.tags.join('、') : '';
    if (!draft.customerNote) draft.customerNote = analysis.summary || '';
    if (!draft.nextFollow) draft.nextFollow = core.suggestedDate(analysis.followupTime);
  }
  async function api(pathname, init = {}, context = null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(init.timeout) || 20000);
    try {
      const accountId = String(context?.accountId || state.activeAccountId || 'default');
      const url = new URL(pathname, window.location.origin);
      if (url.pathname.startsWith('/api/ws/') && !url.searchParams.has('accountId')) url.searchParams.set('accountId', accountId);
      const nextInit = { ...init };
      if (nextInit.body && typeof nextInit.body === 'string' && /^\s*\{/.test(nextInit.body)) {
        try { nextInit.body = JSON.stringify({ ...JSON.parse(nextInit.body), accountId }); } catch {}
      }
      const requestHeaders = { 'Content-Type': 'application/json', ...(nextInit.headers || {}) };
      const mutatingHotProfile = url.pathname.startsWith('/api/ws/hot-chat/profile') && String(nextInit.method || 'GET').toUpperCase() !== 'GET';
      if ((url.pathname === '/api/ws/crm-sync' || mutatingHotProfile) && !Object.keys(requestHeaders).some(key => key.toLowerCase() === 'x-state-version')) {
        const version = getHost()?.getStateVersion?.();
        if (version !== undefined) requestHeaders['X-State-Version'] = String(version || '');
      }
      const execute = async () => fetch(url.pathname + url.search + url.hash, {
        cache: 'no-store',
        ...nextInit,
        ...(canCoalesce ? {} : { signal: controller.signal }),
        headers: requestHeaders,
      });
      const coalescer = window.ZhikeDesktopPerformance?.requestCoalescer;
      const canCoalesce = !nextInit.method || String(nextInit.method).toUpperCase() === 'GET';
      const response = canCoalesce && coalescer
        ? await coalescer(`${accountId}:${url.pathname}${url.search}${url.hash}`, execute, controller.signal)
        : await execute();
      if (controller.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        // Preserve the native bridge's actionable error (for example a
        // recovering sidecar or an expired local session) instead of hiding
        // every failure behind the same generic WS message.
        const error = new Error(body.error || body.message || body.errorCode || 'WS 本机数据服务暂不可用。');
        error.status = response.status; error.code = body.code || body.errorCode || ''; throw error;
      }
      return body;
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('WS 本机数据服务响应超时，请重试。');
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function loadAllConversationPages(context = captureContext('')) {
    const conversations = [], groupConversations = [], seen = new Set(), seenGroups = new Set(), seenCursors = new Set();
    let cursor = '', newest = null;
    // The service page is intentionally bounded; this loop is the product's
    // all-conversations contract. A cursor cycle is treated as corruption
    // rather than silently returning a partial account.
    for (let page = 0; page < 1000; page += 1) {
      const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const result = await api(`/api/ws/conversations?limit=1000${suffix}`, {}, context);
      assertContext(context);
      for (const item of Array.isArray(result.conversations) ? result.conversations : []) {
        const id = String(item?.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        conversations.push(item);
      }
      for (const item of Array.isArray(result.groupConversations) ? result.groupConversations : []) {
        const id = String(item?.id || item?.externalId || '');
        if (!id || seenGroups.has(id)) continue;
        seenGroups.add(id);
        groupConversations.push(item);
      }
      newest = newestConversationWatermark([result.scannedNewest], newest);
      const nextCursor = text(result.nextCursor);
      if (!nextCursor) return { conversations, groupConversations, pages: page + 1, watermark: newest || newestConversationWatermark(conversations) };
      if (seenCursors.has(nextCursor)) throw new Error('WS 会话分页游标重复，已停止加载以避免遗漏或死循环。');
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    throw new Error('WS 会话数量超过单次安全加载范围，未返回不完整结果。');
  }
  function conversationWatermark(value) {
    const updatedAt = text(value?.updatedAt || value?.updated_at);
    const id = text(value?.id);
    return updatedAt && id ? { updatedAt, id } : null;
  }
  function compareConversationWatermarks(left, right) {
    if (!left && !right) return 0;
    if (!left) return -1;
    if (!right) return 1;
    const timeOrder = String(left.updatedAt).localeCompare(String(right.updatedAt));
    return timeOrder || String(left.id).localeCompare(String(right.id));
  }
  function newestConversationWatermark(rows, fallback = null) {
    let newest = fallback;
    for (const row of Array.isArray(rows) ? rows : []) {
      const candidate = conversationWatermark(row);
      if (compareConversationWatermarks(candidate, newest) > 0) newest = candidate;
    }
    return newest;
  }
  function mergeConversationInventory(current, changed, excludedIds = []) {
    const merged = new Map((Array.isArray(current) ? current : []).map(row => [String(row.id), row]));
    for (const id of excludedIds || []) merged.delete(String(id));
    for (const row of Array.isArray(changed) ? changed : []) if (row?.id) merged.set(String(row.id), row);
    return [...merged.values()].sort((left, right) => -compareConversationWatermarks(conversationWatermark(left), conversationWatermark(right)));
  }
  async function loadConversationDeltaPages(context = captureContext('')) {
    const accountId = String(context.accountId || state.activeAccountId || 'default');
    const previousWatermark = state.conversationWatermarks.get(accountId);
    if (!previousWatermark || !state.conversations.length) return loadAllConversationPages(context);
    const conversations = [], groupConversations = [], excludedIds = new Set(), seen = new Set(), seenGroups = new Set(), seenCursors = new Set();
    let cursor = '', newest = previousWatermark;
    for (let page = 0; page < 1000; page += 1) {
      const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
      const result = await api(`/api/ws/conversations?limit=250${suffix}`, {}, context);
      assertContext(context);
      const rows = Array.isArray(result.conversations) ? result.conversations : [];
      for (const item of rows) {
        const id = String(item?.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        conversations.push(item);
      }
      for (const item of Array.isArray(result.groupConversations) ? result.groupConversations : []) {
        const id = String(item?.id || item?.externalId || '');
        if (!id || seenGroups.has(id)) continue;
        seenGroups.add(id);
        groupConversations.push(item);
      }
      for (const id of Array.isArray(result.excludedConversationIds) ? result.excludedConversationIds : []) excludedIds.add(String(id));
      newest = newestConversationWatermark([result.scannedNewest, ...rows], newest);
      const scannedThrough = conversationWatermark(result.scannedThrough) || conversationWatermark(rows.at(-1));
      const crossedPreviousWatermark = Boolean(scannedThrough) && compareConversationWatermarks(scannedThrough, previousWatermark) <= 0;
      const nextCursor = text(result.nextCursor);
      if (crossedPreviousWatermark || !nextCursor) {
        return { conversations, groupConversations, excludedIds: [...excludedIds], pages: page + 1, watermark: newest, incremental: true };
      }
      if (seenCursors.has(nextCursor)) throw new Error('WS 会话增量分页游标重复，已停止加载以避免遗漏或死循环。');
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }
    throw new Error('WS 会话增量超过单次安全加载范围，未更新水位。');
  }
  function applyConversationInventory(result, accountId = state.activeAccountId) {
    const scopedAccountId = String(accountId || 'default');
    const nextRows = result?.incremental
      ? mergeConversationInventory(state.conversations, result.conversations, result.excludedIds)
      : (Array.isArray(result?.conversations) ? result.conversations : state.conversations);
    state.conversations = personalConversationRows(nextRows);
    const watermark = result?.watermark || newestConversationWatermark(state.conversations, state.conversationWatermarks.get(scopedAccountId));
    if (watermark) state.conversationWatermarks.set(scopedAccountId, watermark);
    return state.conversations;
  }
  function ownsWorkspace() {
    return state.active && getHost()?.state?.view === workspaceRoute;
  }
  function boundsForBrowserView() {
    const node = $('#wsBrowserHost');
    if (!node) return { hidden: true };
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const visibleRoute = monitorWorkspace
      ? state.wsWorkspaceView === 'group-monitor' && state.groupMonitorLoginVisible
      : state.wsWorkspaceView === 'chat';
    const hidden = !ownsWorkspace() || !visibleRoute || style.display === 'none' || style.visibility === 'hidden' || rect.width < 40 || rect.height < 40;
    return { hidden, x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
  }
  async function wsBridge(action, context = null, extra = null, { present = false, rememberCapability = true } = {}) {
    if ((COLLECTOR_ACTION_FEATURES[action] && !collectionReady(COLLECTOR_ACTION_FEATURES[action], context?.accountId || state.activeAccountId))
        || (COLLECTOR_SESSION_ACTIONS.has(action) && collectionCapability(context?.accountId || state.activeAccountId).state !== 'available')) {
      const result = collectionBlockedResult(context?.accountId || state.activeAccountId, COLLECTOR_ACTION_FEATURES[action]);
      const error = new Error(result.error);Object.assign(error, result, { data: { collectionCapability: result.collectionCapability } });throw error;
    }
    if (!window.zhikeDesktop?.ws) throw new Error('当前页面没有桌面 WS 视图能力，请从知客安装版打开。');
    const requestedId = String(context?.accountId ?? state.activeAccountId);
    if (!requestedId) throw new Error('请先选择此工作台的 WS 账号。');
    const bounds = boundsForBrowserView();
    const request = { ...(extra && typeof extra === 'object' ? extra : {}), action, accountId: requestedId, workspaceRoute, modulePurpose, bounds };
    if (present && !bounds.hidden && requestedId === state.activeAccountId) {
      // Sample the native observer synchronously after the visible anchor was
      // mounted. Its document and sequence identify this presentation even if
      // the bridge action finishes after the user leaves the page.
      const presentation = window.__zhikeWsNativeBoundsSnapshot?.();
      if (presentation) request.presentation = presentation;
    }
    let result;
    try {
      result = await window.zhikeDesktop.ws(request, action === 'verify-group-identities' ? { timeoutMs: 60000 } : undefined);
    } catch (error) {
      if (error?.code === S5_QA_LIVE_WS_DISABLED) markQaOfflineWorkspaces();
      throw error;
    }
    if ((COLLECTOR_SESSION_ACTIONS.has(action) || COLLECTOR_ACTION_FEATURES[action]) && String(result?.accountId || '') !== requestedId) throw new Error('采集会话账号不匹配，已丢弃返回结果。');
    if (rememberCapability && (!context || contextCurrent({ ...context, conversationId: '' })) && String(result?.accountId || '') === requestedId) rememberCollectionCapability(result, requestedId);
    return result;
  }
  function groupMonitorContext() { return captureContext(''); }
  function discoveredGroupKey(row) {
    if (!isExplicitGroupConversation(row)) return '';
    const key = text(row?.groupJid || row?.externalId || row?.conversationKey).toLowerCase();
    return /^[a-z0-9._-]{1,195}@g\.us$/.test(key) ? key : '';
  }
  function mergeDiscoveredGroupRows(rows = []) {
    const merged = new Map();
    for (const item of [...(Array.isArray(state.discoveredGroupConversations) ? state.discoveredGroupConversations : []), ...(Array.isArray(rows) ? rows : [])]) {
      const normalized = normalizeListItem(item);
      const key = discoveredGroupKey(normalized);
      if (key) merged.set(key, normalized);
    }
    state.discoveredGroupConversations = [...merged.values()].slice(0, 500);
    return state.discoveredGroupConversations;
  }
  function discoveryGroupRows(result = {}) {
    return [
      ...(Array.isArray(result?.groupConversations) ? result.groupConversations : []),
      // Keep compatibility with a collector built before the separate field
      // was introduced; only explicitly identified groups are admitted.
      ...(Array.isArray(result?.excludedConversations) ? result.excludedConversations : []),
    ];
  }
  function groupMonitorEventLabel(type) {
    switch (type) {
      case 'observed': return '首次发现成员';
      case 'joined': return '进群';
      case 'removed': return '被移除';
      case 'left': return '退群';
      default: return '未知事件';
    }
  }
  function hasGroupMonitorTargetGrant(target) {
    return Number.isSafeInteger(target?.targetGrantEpoch) && target.targetGrantEpoch > 0;
  }
  function freshMemberReceipt(target) {
    const age = Date.now() - Date.parse(target.memberReceiptAt);
    return target.enabled && hasGroupMonitorTargetGrant(target) && age >= 0 && age <= 180000;
  }
  function groupMonitorStatusLabel(profile) {
    if (state.s5QaOffline || state.networkStatus) return workspaceConnectionLabel();
    if (!profile) return '未配置';
    if (!profile.enabled) return '已暂停';
    if ((profile.targets || []).some(freshMemberReceipt)) return '群成员自动监测中';
    if (collectionCapability().groupMonitor?.recoveryRequired !== false) return '待重新启动监测';
    if (!collectionReady('groupMonitoring')) return '群组监测不可用';
    if (!(profile.targets || []).some(target => target.enabled && hasGroupMonitorTargetGrant(target))) return '等待启用监测群组';
    return collectionCapability().groupMonitor?.scheduledTargetCount > 0 ? '监控中' : '已配置，等待调度确认';
  }
  function rememberLiveGroupRows(discovery, rows) {
    const monitor = state.groupMonitor;
    if (monitor.discovery !== discovery || monitor.accountId !== state.activeAccountId || !canDiscoverMonitorGroups()
        || !discovery.generation || discovery.generation !== collectionCapability().groupDiscoveryGeneration) return;
    monitor.liveGeneration = discovery.generation;
    for (const row of rows) {
      const groupJid = row?.groupJid;
      if (typeof groupJid !== 'string' || !/^[a-z0-9._-]{1,195}@g\.us$/.test(groupJid)) continue;
      if (!monitor.liveGroups.has(groupJid) && monitor.liveGroups.size >= 500) continue;
      const label = text(row.displayName || row.groupName);
      const groupName = label && label.length <= 100 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(label)
        ? label : groupJid;
      if (groupName !== groupJid || !monitor.liveGroups.has(groupJid))
        monitor.liveGroups.set(groupJid, { groupJid, groupName, displayName: groupName });
    }
  }
  function groupMonitorDiscoveredGroups() {
    const monitor = state.groupMonitor;
    if (monitor.accountId !== state.activeAccountId || !monitor.liveGeneration || state.networkStatus
        || monitor.liveGeneration !== collectionCapability().groupDiscoveryGeneration || !canDiscoverMonitorGroups()) return [];
    return [...monitor.liveGroups.values()];
  }
  function groupMonitorCustomers() {
    const customers = getHost()?.state?.customers;
    return (Array.isArray(customers) ? customers : []).filter(item => item && item.deleted !== true).slice(0, 300);
  }
  function groupDiscoveryRunning() {
    const discovery = state.groupMonitor.discovery;
    return !discovery?.delayed && groupDiscoveryInFlight(discovery);
  }
  function groupDiscoveryInFlight(discovery) {
    return ['starting', 'scanning', 'awaiting-commit'].includes(discovery?.state);
  }
  function isGroupDiscoveryView(view) {
    return view === 'group-monitor' || view === 'groups';
  }
  function canDiscoverMonitorGroups(accountId = state.activeAccountId) {
    return collectionReady('groupMonitoring', accountId) && collectionCapability(accountId).groupDiscoveryReady !== false;
  }
  function hasLinkedDirectory() {
    const monitor = state.groupMonitor;
    return monitor?.accountId === state.activeAccountId && (Boolean(monitor.linkedDirectory?.syncedAt)
      || monitor.catalog?.some(row => row.accountId === monitor.accountId && row.coverage === 'linked-device-participating'));
  }
  function showingPendingGroupDirectory() {
    return state.wsWorkspaceView === 'groups' && groupDirectoryState().groupFilters.identity === 'unverified';
  }
  function displayedGroupDiscovery() {
    const { discovery, latestVerification } = state.groupMonitor;
    return showingPendingGroupDirectory() && latestVerification?.pageGeneration === groupDiscoveryPageGeneration
      ? latestVerification : discovery;
  }
  function groupDiscoveryActionLabel(running = false) {
    if (showingPendingGroupDirectory()) {
      if (!running) return '批量重新核实';
      return state.groupMonitor.discovery?.isVerification ? '正在批量核实…' : '正在读取群组列表…';
    }
    if (state.wsWorkspaceView === 'groups') return running ? '正在同步群组…' : '手动同步群组';
    return running ? '正在发现群组…' : '发现群组';
  }
  function groupDiscoveryActionDisabled(running) {
    return Boolean(state.networkStatus || state.accountBusy || state.busy.collector || state.groupMonitor.busy || running
      || !canDiscoverMonitorGroups() || (showingPendingGroupDirectory() && collectionCapability().groupIdentityVerification !== true));
  }
  function renderUnverifiedGroupNames() {
    const monitor = state.groupMonitor;
    const discovery = displayedGroupDiscovery();
    if (hasLinkedDirectory()) return '';
    const names = discovery?.unverifiedGroupNames;
    if (!monitorWorkspace || monitor.accountId !== state.activeAccountId || state.networkStatus || !collectionReady('groupMonitoring')) return '';
    if (state.wsWorkspaceView === 'groups') {
      const page = groupDirectoryState();
      if (page.groupFilters.identity === 'verified') return '';
      if (!names?.length) return showingPendingGroupDirectory() && !discovery?.isVerification && !discovery?.error && !groupDiscoveryRunning()
        ? '<p class="ws-muted">本次列表读取没有返回可展示的临时群名。</p>' : '';
      const query = text(page.filter).toLocaleLowerCase();
      const matching = names.filter(name => name.toLocaleLowerCase().includes(query));
      return `<section class="ws-group-pending-names" aria-label="临时待核实群名"><strong>临时待核实群名</strong><p class="ws-muted">这些名称来自只读列表。同名群组需要稳定标识才能区分。${discovery.unverifiedGroupNamesTruncated ? '此处最多显示 30 个名称。' : ''}</p>${matching.length ? `<ul>${matching.map(name => `<li>${esc(name)}</li>`).join('')}</ul>` : '<p class="ws-muted">搜索未匹配临时群名。</p>'}</section>`;
    }
    if (!names?.length) return '';
    return `<section class="ws-group-monitor-targets" aria-label="暂时看到的群名"><strong>暂时看到的群名</strong><p class="ws-muted">群名仅供本次查看。添加监测需要核实群标识。${discovery.unverifiedGroupNamesTruncated ? '此处最多显示 30 个群名。' : ''}</p><ul>${names.map(name => `<li>${esc(name)}</li>`).join('')}</ul></section>`;
  }
  function groupDiscoveryZeroEvidence(discovery) {
    const reasons = {
      'list-unavailable': '本次未找到可读取的 WhatsApp 聊天列表。',
      'no-rendered-rows': 'WhatsApp 群组列表暂未显示可读取的行。',
      'group-id-unverified': '列表已显示，部分群组标识尚未核实。',
      'no-group-evidence': discovery.unverifiedGroupNames?.length ? '本次未核实群组标识。' : 'WhatsApp 群组列表本次未返回可核实的群组。',
    };
    const reason = reasons[discovery.zeroReason];
    if (!reason) return '';
    const evidence = [];
    if (discovery.listRoot === 'none') evidence.push('未识别到聊天列表区域');
    else if (['pane-side', 'semantic'].includes(discovery.listRoot)) evidence.push('已识别到聊天列表区域');
    if (discovery.observedRows != null) evidence.push(`单屏最多观察到 ${discovery.observedRows} 行聊天`);
    if (discovery.unidentifiedGroupRows > 0) evidence.push(`标识未核实的疑似群聊单屏最多 ${discovery.unidentifiedGroupRows} 行`);
    const issue = {
      'missing-field': '可见群组行缺少可读取的身份字段。',
      'unusable-field': '有群组行带有身份字段，但其内容不足以核实群标识。',
      'conflicting': '有群组行同时指向不同群标识，已跳过该行。请以已核实的本机目录为准。',
    }[discovery.rowIdentityIssue] || '';
    const openedPane = {
      'missing-header': '已打开的聊天页面缺少可核实的页头。',
      'missing-binding': '已打开的聊天页面没有提供可核实的群组标识。',
      'conflicting-binding': '已打开的聊天页面存在不一致的身份信息，无法确认目标群组。',
    }[discovery.openedPane] || '';
    return reason + (evidence.length ? `${evidence.join('，')}。` : '') + issue + openedPane;
  }
  function groupRowStructureReport() {
    const monitor = state.groupMonitor;
    const discovery = displayedGroupDiscovery();
    if (!discovery?.rowStructure || !ownsGroupDiscoveryPage() || state.networkStatus || state.busy.collector || !canDiscoverMonitorGroups()
      || monitor.accountId !== state.activeAccountId || discovery.pageGeneration !== groupDiscoveryPageGeneration
      || discovery.state !== 'complete' || discovery.verifiedGroupCount !== 0) return null;
    const { sampledRows, truncated, neutralPeerRows, nestedPeerRows, conflictingPeerRows, outcome } = discovery.rowStructure;
    const outcomeLabel = {
      'neutral-peer': '发现行级身份字段，仍未核实群标识',
      'nested-peer-only': '仅发现嵌套身份字段，未能确认其归属',
      conflict: '发现身份字段冲突，无法确认群标识',
      'no-peer-observed': '样本中未发现可读取的身份字段',
    }[outcome];
    return [
      ['抽样行数', sampledRows], ['行级身份字段', neutralPeerRows], ['嵌套身份字段', nestedPeerRows], ['字段冲突', conflictingPeerRows],
      ['抽样范围', truncated ? '达到抽样上限' : '本次抽样'], ['结果', outcomeLabel],
    ];
  }
  function groupDiscoveryReport() {
    const discovery = displayedGroupDiscovery();
    if (discovery?.isVerification && (showingPendingGroupDirectory() || discovery.automaticVisit) && ownsGroupDiscoveryPage() && !state.networkStatus && !state.busy.collector
      && canDiscoverMonitorGroups() && state.groupMonitor.accountId === state.activeAccountId
      && discovery.pageGeneration === groupDiscoveryPageGeneration) {
      const failure = discovery.state === 'failed' && discovery.failure;
      if (failure) {
        const lines = [[failure.stageField, failure.stageLabel], ['停止原因', failure.message]];
        if (failure.observation) lines.push(['结束时的页面状态', failure.observation]);
        if (failure.elapsedMs != null) lines.push(['耗时', `${failure.elapsedMs} 毫秒`]);
        return { name: '核实诊断', summary: '本次核实诊断', lines };
      }
      if (discovery.state === 'complete' && discovery.verification && (discovery.verifiedGroupCount === 0 || discovery.verification.unverifiedPaneRows > 0)) {
        const { visitedRows, unconfirmedTypeRows, unverifiedPaneRows, limited } = discovery.verification;
        const lines = [
          ['群组列表', '已确认'], ['已尝试核实的候选行', visitedRows], ['群类型未确认而跳过的行', unconfirmedTypeRows],
          ['尝试后仍无可信标识的行', unverifiedPaneRows], ['已核实群组', discovery.verifiedGroupCount],
          ...groupVerificationReasons(discovery.verification),
          ['候选覆盖', limited ? '达到本次检查上限' : '已检查本次可访问的候选'],
        ];
        return { name: '核实诊断', summary: '本次核实诊断', lines };
      }
    }
    const lines = groupRowStructureReport();
    return lines ? { name: '结构报告', summary: '群组结构报告', lines, note: '本机只读抽样。各项按行计数，同一行可能计入多项。' } : null;
  }
  function renderGroupDiscoveryReport(report = groupDiscoveryReport(), open = false) {
    if (!report) return '';
    const canCopy = typeof window.zhikeDesktop?.tools === 'function';
    return `<details class="ws-group-structure-report" data-ws-structure-key="${esc(JSON.stringify(report))}"${open ? ' open' : ''}><summary>${esc(report.summary)}</summary><dl>${report.lines.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${report.note ? `<p class="ws-muted">${esc(report.note)}</p>` : ''}${canCopy ? `<button type="button" class="btn small" data-ws-action="group-discovery-copy-structure">复制${esc(report.name)}</button>` : ''}</details>`;
  }
  const VERIFIED_VISIBLE_GROUP_COVERAGE = 'verified-visible-sidebar';
  function groupFilterDiagnosticMessage(diagnostic, toolbarDetail = '') {
    const details = {
      'list-unavailable': '采集页未找到可读取的聊天列表。',
      'sidebar-unavailable': '采集页无法核实聊天列表所属区域。',
      'filter-bar-unverified': '采集页无法核实 WhatsApp 的筛选栏。',
      'group-control-unavailable': '已找到筛选栏，无法定位可读取的群组入口。',
    };
    if (diagnostic === 'filter-bar-unverified') {
      const toolbarDetails = {
        'toolbar-not-found': '采集页未找到筛选栏。',
        'control-family-unverified': '已看到筛选按钮，但无法核实它们所属的筛选栏。',
        'active-unobserved': '已找到筛选按钮，但未能确定当前选中项。',
        'active-conflicting': '筛选栏显示了相互冲突的选中状态。',
        'controls-conflicting': '筛选栏中有重复或冲突的筛选按钮。',
      };
      if (Object.hasOwn(toolbarDetails, toolbarDetail)) return toolbarDetails[toolbarDetail];
    }
    return Object.hasOwn(details, diagnostic) ? details[diagnostic] : '';
  }
  function groupVerificationFailure(failure) {
    const stages = {
      'waiting-monitor': '等待当前监测操作', 'switching-filter': '确认 WhatsApp 群组列表',
      'probing-search': '核对群组搜索结果', 'verifying-rows': '尝试核实候选群聊',
      scope: '核对采集范围', webview: '读取采集页面', unknown: '未返回阶段',
    };
    if (!failure || !['native', 'adapter'].includes(failure.source) || !Object.hasOwn(stages, failure.stage)) return null;
    const native = {
      'poll-deadline': '等待专用后台完成核实超时。',
      'webview-response-timeout': '等待 WhatsApp 页面响应超时。',
      'webview-response-failed': '未能读取专用 WhatsApp 页面的核实结果。',
      'invalid-adapter-response': '专用后台没有返回有效的核实结果。',
      'native-scope-changed': '核实期间，专用会话或页面已改变。',
      'adapter-entry-unavailable': '当前专用页面缺少批量核实入口。',
    };
    const adapter = {
      'active-groups-unconfirmed': '无法确认当前列表属于 WhatsApp 的群组筛选。',
      'search-editor-unavailable': '无法确认 WhatsApp 的群组搜索入口。',
      'search-no-empty-results': '无法确认群组搜索已进入可核验的空结果状态。',
      'search-no-restored-results': '结束核验搜索后，无法确认群组列表已恢复。',
      'search-ownership-lost': '无法继续确认群组搜索仍属于当前列表，已停止核实。',
      'list-scope-changed': '核实期间，WhatsApp 的群组列表已改变。',
      'document-hidden': '浏览器已将专用采集页面置于隐藏状态，本次核实已停止。',
      'render-not-attested': '无法确认当前可见内容仍来自同一群组列表。',
      'groups-list-still-loading': '已确认 WhatsApp 群组筛选，等待结束时聊天列表仍显示加载中。',
      'monitor-visit-busy': '专用会话仍在观察已启用监测的群组。',
      'adapter-rejected': '本次未取得能确认 WhatsApp 群组列表或群聊归属的证据。',
    };
    const messages = failure.source === 'native' ? native : adapter;
    if (!Object.hasOwn(messages, failure.code)) return null;
    const listObservations = {
      'awaiting-all-view': '切换到“所有”以核对列表的步骤尚未完成。',
      'filter-selection-unknown': '页面未显示可确认的当前筛选。',
      'other-filter-selected': '当前选中的是其他筛选。',
      'groups-render-unsettled': '已看到群组筛选，列表尚未连续三次通过稳定性检查。',
      'groups-search-observed': '已读到群组搜索提示，仍缺少该筛选与列表对应的证据。',
      'groups-no-visible-candidate': '已读到群组搜索提示，采集页的可见范围内没有找到可用于核实的候选行。',
      'groups-search-field-unavailable': '已读到群组搜索提示，无法确认属于该列表的空搜索框。',
      'groups-search-focus-unconfirmed': '已找到群组搜索框，专用后台未能确认输入焦点。',
      'groups-search-unconfirmed': '群组筛选可见，未读到可确认的群组搜索提示。',
    };
    const observation = failure.source === 'adapter' && failure.stage === 'switching-filter' && failure.code === 'render-not-attested'
      && typeof failure.observation === 'string' && Object.hasOwn(listObservations, failure.observation) ? listObservations[failure.observation] : '';
    const lastObservedStage = ['adapter-rejected', 'poll-deadline'].includes(failure.code);
    const earlyAdapterFailures = {
      'waiting-monitor': ['monitor-visit-busy'],
      'switching-filter': ['active-groups-unconfirmed', 'search-editor-unavailable', 'render-not-attested', 'groups-list-still-loading'],
      'probing-search': ['search-editor-unavailable', 'search-no-empty-results', 'search-no-restored-results', 'search-ownership-lost'],
    };
    const beforeAttempts = (failure.source === 'adapter' && earlyAdapterFailures[failure.stage]?.includes(failure.code))
      || (failure.source === 'native' && failure.stage === 'webview' && failure.code === 'adapter-entry-unavailable');
    return {
      message: messages[failure.code], observation,
      stageField: lastObservedStage ? '最近报告阶段' : '核实阶段', stageLabel: stages[failure.stage], beforeAttempts,
      elapsedMs: Number.isSafeInteger(failure.elapsedMs) && failure.elapsedMs >= 0 && failure.elapsedMs <= 60000 ? failure.elapsedMs : null,
      retryHint: failure.source === 'adapter' && failure.stage === 'switching-filter' && failure.code === 'groups-list-still-loading'
        ? '等待监测会话中的群组列表加载稳定后，可再点一次“批量重新核实”。' : '',
    };
  }
  function renderGroupVerificationResult() {
    const discovery = displayedGroupDiscovery();
    if (!showingPendingGroupDirectory() || state.networkStatus || !collectionReady('groupMonitoring')
      || !discovery?.isVerification || !['awaiting-commit', 'complete', 'failed'].includes(discovery.state)) return '';
    const attemptedRows = discovery.verification?.visitedRows;
    const identified = discovery.verifiedGroupCount > 0;
    const saved = identified && discovery.receiptConfirmed;
    const noAttempt = attemptedRows === 0 || discovery.failure?.beforeAttempts;
    const groups = [
      ['访问候选群聊', noAttempt ? '尚未尝试' : attemptedRows ? `已尝试核实 ${attemptedRows} 个候选群聊` : '未返回访问结果'],
      ['群组标识', identified ? `已核实 ${discovery.verifiedGroupCount} 个` : '未取得确认'],
      ['本机目录', saved ? '已收到保存回执' : identified ? '等待保存回执' : noAttempt ? '本次无新增' : '未确认本次保存'],
      ['成员监测', saved ? '可从已核实目录另行启用' : '本次未启用'],
    ];
    return `<dl class="ws-group-verification-result" aria-label="本次核实结果">${groups.map(([name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  }
  function groupDiscoveryMessage() {
    if (state.s5QaOffline || state.networkStatus || state.groupMonitorLoginVisible) return '';
    const capability = collectionCapability();
    if (capability.reauthenticationBlocked) return dedicatedRelinkMessage;
    const discovery = displayedGroupDiscovery();
    const pendingDirectory = showingPendingGroupDirectory();
    const readLabel = groupDiscoveryActionLabel();
    const groups = groupMonitorDiscoveredGroups();
    const count = groups.length;
    const candidateMessage = count ? `可选 ${count} 个群组，请在下方选择并添加。` : '';
    const missingNameNote = groups.some(group => group.groupName.toLowerCase() === group.groupJid.toLowerCase())
      ? '有群组仅显示已核实的群标识，群名尚未核实。' : '';
    if (capability.state !== 'available') return '暂时无法发现群组，仍可查看已保存的群组和事件。';
    if (!collectionReady('groupMonitoring')) {
      return capability.collectorState === 'paused'
        ? '点击“开始／继续采集会话”，使用此账号现有的 WhatsApp 会话。'
        : '请打开监测账号页面完成登录，等待 WhatsApp 聊天列表加载。';
    }
    if (capability.groupDiscoveryReady === false) return '正在准备专用采集会话。';
    if (discovery?.error) return discovery.isVerification ? discovery.error : `${discovery.error}${candidateMessage}${missingNameNote}`;
    if (!discovery && pendingDirectory && !capability.groupIdentityVerification) return '';
    if (!discovery && canAutomaticallyVerifyGroups()) return '专用会话已就绪，将自动核实 WhatsApp 群组。';
    if (!discovery) return count && !pendingDirectory ? candidateMessage + missingNameNote : `点击“${readLabel}”，读取监测账号当前可访问的群组。`;
    const { state: phase, coverage, verifiedGroupCount, hasUnidentifiedGroups, listReady } = discovery;
    if (coverage === VERIFIED_VISIBLE_GROUP_COVERAGE && verifiedGroupCount > 0) {
      const detail = groupFilterDiagnosticMessage(discovery.filterDiagnostic) || '本次未能核实 WhatsApp 群组筛选。';
      const scope = `本次仅核实当前可见聊天列表中的 ${verifiedGroupCount} 个群组。${detail}`;
      if (discovery.delayed) return `${scope}保存进度暂未更新，可点击“${readLabel}”重新检查。${candidateMessage}`;
      if (phase === 'awaiting-commit') return `${scope}正在保存到本机目录…${pendingDirectory ? '' : candidateMessage}`;
      if (pendingDirectory) return `${scope}可切换到“已核实”查看本机目录。`;
      return `${scope}${candidateMessage || '正在读取本机目录…'}${missingNameNote}`;
    }
    if (discovery.delayed) return discovery.isVerification ? '核实结果的保存进度暂未更新。可查看本机目录。'
      : `群组发现进度暂未更新。可点击“${readLabel}”重新检查。${candidateMessage}`;
    if (phase === 'starting' || phase === 'scanning') return discovery.isVerification ? '正在批量核实…'
      : `${groupDiscoveryActionLabel(true)}${pendingDirectory ? '' : candidateMessage}`;
    if (phase === 'awaiting-commit') return discovery.isVerification ? '正在等待本机目录保存。'
      : `已核实 ${verifiedGroupCount} 个群组，正在保存目录…${pendingDirectory ? '' : candidateMessage}`;
    const unidentified = hasUnidentifiedGroups ? ' 部分群聊的标识尚未核实。' : '';
    const zeroEvidence = groupDiscoveryZeroEvidence(discovery);
    if (discovery.isVerification && phase === 'complete') {
      const { verification } = discovery;
      const limited = verification?.limited === true;
      let scope = '本次仅覆盖可安全读取的候选范围。';
      if (limited && !discovery.automaticVisit) scope = '本次仅覆盖部分候选。可点“批量重新核实”继续检查后面的候选群聊。';
      if (limited && discovery.automaticVisit) scope = state.groupMonitor.automaticVerification?.noProgress >= 3
        ? '连续三批没有新增已核实群组。群组列表变化后会再检查。'
        : '本次仅覆盖部分候选，将自动继续核实下一批群组。';
      const attempted = verification?.visitedRows ? `本次已尝试核实 ${verification.visitedRows} 个候选群聊。` : '';
      const skipped = verification?.unconfirmedTypeRows ? `已跳过 ${verification.unconfirmedTypeRows} 行无法确认群类型的候选。` : '';
      const unknown = verification?.unverifiedPaneRows ? `${verification.unverifiedPaneRows} 个已尝试的候选群聊未取得可核实标识。` : '';
      if (verifiedGroupCount > 0) {
        const missingName = state.groupCatalog.some(group => group.accountId === state.activeAccountId
          && discovery.verifiedGroupKeys?.has(group.groupJid) && group.identityStatus === 'verified' && !text(group.verifiedName));
        const nameNote = missingName ? '部分群组的标识已核实，WhatsApp 尚未提供可确认的群名。可在群组详情设置本机别名。' : '';
        const detail = discovery.receiptConfirmed ? '可查看本机已核实目录。' : '尚未收到本次保存回执。';
        return `${scope}${unknown}${detail}${nameNote}`;
      }
      const retryNote = limited ? '' : '页面未变化时，无需重复核实。';
      if (verification?.visitedRows === 0) return `本次未找到可安全打开的群聊。${scope}${skipped}${retryNote}`;
      const reasons = groupVerificationReasons(verification);
      const primaryReason = reasons.length ? `最常见的情况是${reasons[0][0]}（${reasons[0][1]} 行）。` : '';
      const checkedNote = reasons.length && limited ? '已检查的行可等页面变化后再核实。' : retryNote;
      return `${attempted}本次未取得稳定群组标识。${primaryReason}${scope}${primaryReason ? '' : unknown}${skipped}${checkedNote}`;
    }
    if (pendingDirectory && phase === 'complete') {
      if (verifiedGroupCount > 0) return `只读列表核实了 ${verifiedGroupCount} 个群组标识。可切换到“已核实”查看本机目录。${unidentified}`;
      const next = capability.groupIdentityVerification === true ? '可点击“批量重新核实”，由专用后台尝试访问候选群聊。' : '';
      return `只读列表未取得稳定群组标识。${zeroEvidence}${next}`;
    }
    if (phase === 'complete' && verifiedGroupCount === 0 && !discovery.receiptConfirmed && zeroEvidence) {
      return `${zeroEvidence}${candidateMessage}${missingNameNote}`;
    }
    if (count) return `${coverage === 'page-list-scanned' ? candidateMessage : `可选 ${count} 个群组 · 部分覆盖。请在下方选择并添加。`}${missingNameNote}${unidentified}`;
    if (discovery.receiptConfirmed || verifiedGroupCount > 0) return state.groupMonitor.loading ? '已核实群组，正在读取本机目录…' : '已核实群组。若群组仍未显示，请点击下方“刷新”。';
    if (zeroEvidence) return zeroEvidence;
    if (unidentified) return unidentified.trim();
    if (discovery.unverifiedGroupNames?.length) return '本次未核实群组标识。';
    return phase === 'partial' || !listReady ? '暂未从可见列表识别到群组。' : '本次扫描未识别到群组。';
  }
  function renderGroupMonitorPicker(monitor, disabled) {
    const groups = groupMonitorDiscoveredGroups();
    const names = new Map();
    for (const group of groups) names.set(group.displayName, (names.get(group.displayName) || 0) + 1);
    const options = groups.map(group => {
      const label = names.get(group.displayName) > 1 ? `${group.displayName} · ${group.groupJid}` : group.displayName;
      return `<option value="${esc(group.groupJid)}" ${group.groupJid === monitor.draftSelectedJid ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('');
    return `<div class="ws-group-monitor-picker"><select id="wsGroupMonitorPicker" aria-label="从当前 WS 群组选择" ${groups.length ? '' : 'disabled'}><option value="">${groups.length ? '从当前 WS 群组选择' : '暂无可选群组'}</option>${options}</select><button class="btn small" data-ws-action="group-monitor-add-selected" ${disabled || !groups.length || !monitor.draftSelectedJid ? 'disabled' : ''}>添加所选群组</button></div>${groups.length >= 500 ? '<p class="ws-muted">当前选择器最多列出本次会话识别的 500 个群组。</p>' : ''}`;
  }
  function groupEventCrmReadOnly(event) {
    return event?.crmWriteAllowed === false || event?.data?.qaOnly === true;
  }
  function renderGroupMonitorBody() {
    const capabilityBlocked = !collectionReady('groupMonitoring');
    const monitor = state.groupMonitor || {};
    const locked = monitor.busy || monitor.loading;
    const profile = monitor.profile;
    const health = monitor.health || {};
    const eventCounts = health.eventCounts || {};
    const runtime = collectionCapability().groupMonitor;
    const scheduledCount = Number(runtime?.scheduledTargetCount || 0);
    const needsRestart = runtime?.recoveryRequired !== false;
    const coverageLabels = {
      'not-observed': '尚未观察', 'target-not-visible': '当前未定位到群组，可在群组管理重新核实', 'group-not-verified': '未能核实当前群组',
      'rendered-events-only': '已读取页面事件', 'rendered-members': '已读取页面成员', 'no-readable-members': '已核实群组，当前页面没有可读取的成员或事件',
    };
    const liveTargets = new Map((collectionCapability().groupMonitorTargets || []).map(target => [String(target.targetId), target]));
    const groupPicker = renderGroupMonitorPicker(monitor, locked || capabilityBlocked);
    if (!profile) return `<div class="ws-group-monitor-empty">${monitor.error ? `<p class="ws-error-line" role="alert">${esc(monitor.error)}</p>` : ''}<p>发现群组后，选择并添加一个群组即可创建监测配置。</p>${groupPicker}<button class="btn small" data-ws-action="group-monitor-create" ${locked ? 'disabled' : collectionControlAttributes('groupMonitoring')}>创建监测配置</button></div>`;
    const catalogByJid = new Map((state.groupCatalog || []).filter(group => group.accountId === profile.accountId).map(group => [group.groupJid, group]));
    const targetRows = (Array.isArray(profile.targets) ? profile.targets : []).map(target => {
      const candidate = liveTargets.get(String(target.id));
      const observed = target.enabled && candidate?.targetGrantEpoch === target.targetGrantEpoch ? candidate : undefined;
      const coverage = coverageLabels[observed?.coverage];
      const group = catalogByJid.get(target.groupJid);
      const configuredName = text(target.groupName);
      const name = text(group?.alias || group?.verifiedName || configuredName || target.groupJid);
      const verifiedName = text(group?.verifiedName);
      const showConfiguredName = configuredName && configuredName !== name && configuredName !== verifiedName && configuredName !== target.groupJid;
      const channel = text(target.data?.channelName || target.data?.sourceName || '');
      const groupFanType = text(target.data?.groupFanType || target.data?.groupFanSource || '');
      return `<div class="ws-group-monitor-target"><div><strong>${esc(name)}</strong>${verifiedName && verifiedName !== name ? `<small>最近核实群名 <span>${esc(verifiedName)}</span></small>` : ''}${showConfiguredName ? `<small>监测配置名称 <span>${esc(configuredName)}</span></small>` : ''}<small>${esc(target.groupJid)}${channel ? ` · 渠道：${esc(channel)}` : ''}${groupFanType ? ` · 群粉类型：${esc(groupFanType)}` : ''} · ${target.enabled ? (!hasGroupMonitorTargetGrant(target) ? '授权待核实' : freshMemberReceipt(target) ? '成员回包 ' + esc(displayTime(target.memberReceiptAt)) : observed ? '已纳入调度' : '已配置，尚未调度') : '未启用'}${coverage ? ` · ${esc(coverage)}` : ''}${observed?.lastObservedAt ? ` · ${esc(displayTime(observed.lastObservedAt))}` : ''}</small></div><button class="btn small ${target.enabled ? '' : 'primary'}" data-ws-action="group-monitor-target-toggle" data-target-id="${esc(target.id)}" data-enabled="${target.enabled ? 'true' : 'false'}" ${locked ? 'disabled' : !target.enabled ? collectionControlAttributes('groupMonitoring') : ''}>${target.enabled ? '停止' : '启用'}</button></div>`;
    }).join('');
    const customers = groupMonitorCustomers();
    const eventRows = (Array.isArray(monitor.events) ? monitor.events : []).map(event => {
      const groupName = text(event.data?.verifiedGroupName || event.data?.groupName || event.groupJid);
      const customer = customers.find(item => String(item.id) === String(event.customerId || ''));
      const status = text(event.status || 'pending');
      const autoRegistered = event.data?.autoRegistered === true;
      const pending = ['pending', 'review'].includes(status);
      const qaObservation = pending && groupEventCrmReadOnly(event);
      const statusLabel = qaObservation ? '验收观测' : status === 'applied' ? (autoRegistered ? '已自动登记' : '已写入档案') : status === 'review' ? '待人工确认' : status === 'pending' ? '待关联客户' : '已忽略';
      const ignoreButton = `<button class="btn small" data-ws-action="group-monitor-ignore" data-event-id="${esc(event.id)}">忽略</button>`;
      let detail;
      if (qaObservation) {
        detail = `<small>此事件仅供 S5 验收核对。</small><div class="ws-group-monitor-event-actions">${ignoreButton}</div>`;
      } else if (customer) {
        detail = `<small>${autoRegistered ? '已自动登记：' : '已关联：'}${esc(customer.name || customer.id)}</small>`;
      } else if (pending) {
        const options = [`<option value="">选择现有客户</option>`, ...customers.map(item => `<option value="${esc(item.id)}">${esc(item.name || item.rawPhone || item.phone || item.id)}</option>`)].join('');
        detail = `<div class="ws-group-monitor-event-actions"><select data-group-monitor-customer="${esc(event.id)}">${options}</select><button class="btn small primary" data-ws-action="group-monitor-resolve" data-event-id="${esc(event.id)}">关联并写入</button>${ignoreButton}</div>`;
      } else {
        detail = `<small>${esc(event.reviewReason || '未匹配现有客户')}</small>`;
      }
      return `<article class="ws-group-monitor-event" data-event-id="${esc(event.id)}"><div class="ws-group-monitor-event-head"><strong>${esc(groupMonitorEventLabel(event.eventType))} · ${esc(groupName)}</strong><span class="ws-group-monitor-badge status-${esc(status)}">${esc(statusLabel)}</span></div><p>${esc(event.memberPhone || event.memberJid || '未知成员')} · ${esc(displayTime(event.eventAt || event.observedAt))} · 置信度 ${Math.round(Number(event.confidence || 0) * 100)}%</p>${detail}</article>`;
    }).join('');
    const loadedAutoRegisteredCount = (Array.isArray(monitor.events) ? monitor.events : []).filter(event => event.status === 'applied' && event.data?.autoRegistered === true).length;
    const autoRegisteredCount = Number.isFinite(Number(eventCounts.autoRegistered)) ? Number(eventCounts.autoRegistered) : loadedAutoRegisteredCount;
    const filter = monitor.statusFilter || 'all';
    const draft = monitor;
    const addTargetForm = `<div class="ws-group-monitor-add">${groupPicker}<details${draft.draftJid || draft.draftName ? ' open' : ''}><summary>高级 · 按已知标识新增目标</summary><div class="ws-group-monitor-manual"><input id="wsGroupMonitorJid" value="${esc(draft.draftJid || '')}" placeholder="群组标识" maxlength="180"><input id="wsGroupMonitorName" value="${esc(draft.draftName || '')}" placeholder="群组名称（可选）" maxlength="240"><button class="btn small primary" data-ws-action="group-monitor-add-target" ${locked || capabilityBlocked ? 'disabled' : ''}>手动添加</button></div></details></div>`;
    const enabledTargets = (profile.targets || []).filter(target => target.enabled && hasGroupMonitorTargetGrant(target));
    const receipts = enabledTargets.filter(freshMemberReceipt);
    const memberRunning = profile.enabled && receipts.length > 0 && !state.networkStatus && !state.s5QaOffline;
    const statusClass = memberRunning ? 'status-running' : state.s5QaOffline ? '' : state.networkStatus || capabilityBlocked ? 'status-blocked' : !profile.enabled ? 'status-paused' : scheduledCount > 0 && enabledTargets.length ? 'status-running' : '';
    const configuredCount = (profile.targets || []).filter(item => item.enabled).length;
    const cycleMinutes = Math.ceil(Number(runtime?.estimatedCycleSec || 0) / 60);
    const scheduleSummary = memberRunning ? `已配置 ${configuredCount} 个群 · 近 3 分钟收到成员回包 ${receipts.length} 个群 · 页面事件调度 ${scheduledCount} 个目标` : `已配置 ${configuredCount} 个监测目标 · 当前可调度 ${scheduledCount} 个 · 上限 500 个`
      + (cycleMinutes ? ` · 每轮至少约 ${cycleMinutes} 分钟（每 ${runtime.intervalSec} 秒调度一个目标，任务占用或离线会更久）` : ' · 本次尚无调度确认');
    const recoveryNotice = needsRestart && !memberRunning ? '<p class="ws-muted">需重新打开专用页并启动监测；独立会话或目标授权失效时请重新登录或授权。保存的配置和历史心跳不代表本次已经恢复。</p>' : '';
    const monitorActive = profile.enabled && (!needsRestart || memberRunning);
    return `${collectionCapabilityNotice()}<div class="ws-group-monitor-toolbar"><div><span class="ws-group-monitor-status ${statusClass}"><i></i>${esc(groupMonitorStatusLabel(profile))}</span><small>${esc(scheduleSummary)}</small>${recoveryNotice}</div><div class="ws-group-monitor-actions"><button class="btn small ${monitorActive ? '' : 'primary'}" data-ws-action="group-monitor-toggle" data-enabled="${monitorActive ? 'true' : 'false'}" ${locked ? 'disabled' : !monitorActive ? collectionControlAttributes('groupMonitoring') : ''}>${monitorActive ? '暂停监测' : '启动监测'}</button></div></div><div class="ws-group-monitor-stats"><span>已写入 <b>${Number(eventCounts.applied || 0)}</b></span><span>自动登记 <b>${autoRegisteredCount}</b></span><span>待关联 <b>${Number(eventCounts.pending || 0)}</b></span><span>待确认 <b>${Number(eventCounts.review || 0)}</b></span><span>已忽略 <b>${Number(eventCounts.ignored || 0)}</b></span></div><div class="ws-group-monitor-targets"><div class="ws-group-monitor-section-title"><strong>监控群组</strong><small>只监测明确添加的 WS 群组</small></div>${addTargetForm}${targetRows || '<p class="ws-muted">尚未添加监测群组。群组标识核实后，可从上方列表添加。</p>'}</div><div class="ws-group-monitor-events"><div class="ws-group-monitor-section-title"><strong>最近群成员事件</strong><select id="wsGroupMonitorStatusFilter"><option value="all" ${filter === 'all' ? 'selected' : ''}>全部</option><option value="pending" ${filter === 'pending' ? 'selected' : ''}>待关联</option><option value="review" ${filter === 'review' ? 'selected' : ''}>待确认</option><option value="applied" ${filter === 'applied' ? 'selected' : ''}>已写入</option></select></div>${eventRows || '<p class="ws-muted">暂无本机已保存的群成员事件。</p>'}</div>${monitor.error ? `<p class="ws-error-line">${esc(monitor.error)}</p>` : ''}<p class="ws-muted">确认的进退群事件会更新客户状态。白名单号码不会自动建档或变更进退群状态。待审核事件保留供核对。</p>`;
  }
  function renderGroupMonitorCard() {
    return `<section id="wsGroupMonitorCard" class="ws-card ws-group-monitor-card" data-assist-section="diagnostics"><div class="ws-card-heading"><div><strong>群组与进退群事件</strong><span>群组绑定、监测状态与本机事件</span></div><button class="btn small" data-ws-action="group-monitor-refresh" ${state.groupMonitor?.loading || state.groupMonitor?.busy ? 'disabled' : ''}>${state.groupMonitor?.loading ? '刷新中…' : '刷新'}</button></div><div data-group-monitor-body>${renderGroupMonitorBody()}</div></section>`;
  }
  function renderBroadcastCard() {
    const b = state.broadcast || {};
    const candidates = broadcastCandidates();
    const selected = new Set([...b.selectedIds].map(String));
    const attachments = Array.isArray(b.attachments) ? b.attachments : [];
    const candidateRows = candidates.slice(0, 80).map(item => {
      const id = String(item.id);
      const title = text(item.title || item.externalId || id);
      const preview = text(item.lastMessageText || '').slice(0, 46);
      return `<label class="ws-broadcast-recipient"><input type="checkbox" data-ws-broadcast-select="${esc(id)}" ${selected.has(id) ? 'checked' : ''}><span><strong>${esc(title)}</strong><small>${esc(item.externalId || '')}${preview ? ` · ${esc(preview)}` : ''}</small></span></label>`;
    }).join('');
    const planRows = broadcastPlanRows().map(item => {
      const target = state.conversations.find(row => String(row.id) === String(item.conversationId));
      const title = text(target?.title || target?.externalId || item.conversationId);
      const canSend = broadcastCanRetry(item);
      const attachmentCount = Array.isArray(item.attachments) ? item.attachments.length : 0;
      const payloadLabel = attachmentCount ? `媒体 ${attachmentCount} 个${item.caption || item.originalText ? ' · 含说明' : ''}` : '文本';
      return `<div class="ws-broadcast-plan-row"><span><strong>${esc(title)}</strong><small>${esc(broadcastDeliveryLabel(item))} · ${esc(payloadLabel)}</small></span>${canSend ? `<button class="btn small" data-ws-action="send-broadcast-item" data-broadcast-audit-id="${esc(item.id)}" ${b.loading ? 'disabled' : ''}>在当前会话发送</button>` : '<span class="ws-broadcast-sent">已阻止重发</span>'}</div>`;
    }).join('');
    const attachmentRows = attachments.map(item => `<li class="ws-broadcast-attachment"><span class="ws-broadcast-attachment-kind">${esc(broadcastAttachmentKind(item).toUpperCase())}</span><span class="ws-broadcast-attachment-copy"><strong>${esc(item.fileName || 'attachment')}</strong><small>${esc(item.mimeType || 'application/octet-stream')} · ${Math.max(1, Math.round(Number(item.sizeBytes || item.size || 0) / 1024))} KB · ${esc(item.mediaId || '未上传')}</small></span><button class="icon-button" data-ws-action="remove-broadcast-attachment" data-attachment-id="${esc(item.id || item.mediaId)}" title="移除附件">×</button></li>`).join('');
    return `<section id="wsBroadcastCard" class="ws-card ws-broadcast-card" data-assist-section="broadcast">
      <div class="ws-card-heading"><div><strong>群发与翻译</strong><span>只面向已读一对一会话；文本、图片、视频、音频和文件均先入队再逐条确认</span></div><span class="ws-broadcast-count">已选 ${selected.size}/${candidates.length}</span></div>
      <div class="ws-broadcast-toolbar"><button class="btn small" data-ws-action="broadcast-select-all" ${!candidates.length ? 'disabled' : ''}>全选已读</button><button class="btn small" data-ws-action="broadcast-clear-selection">清空</button><span class="ws-muted">未读会话、普通群聊和未确认目标不会加入群发。</span></div>
      <div class="ws-broadcast-recipient-list">${candidateRows || '<p class="ws-muted">当前账号没有可群发的已读一对一会话。</p>'}</div>
      <textarea id="wsBroadcastText" rows="3" placeholder="输入群发原文或媒体说明；发送前可以先生成译文预览。">${esc(b.originalText || '')}</textarea>
      <div class="ws-broadcast-attachment-toolbar"><input id="wsBroadcastFiles" type="file" multiple accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip" hidden><button class="btn small" data-ws-action="pick-broadcast-files" ${b.uploading || b.loading ? 'disabled' : ''}>${b.uploading ? '上传中…' : '添加图片 / 文件'}</button><span class="ws-muted">最多 10 个附件，单个不超过 24 MB</span></div>
      ${attachments.length ? `<ul class="ws-broadcast-attachments" aria-label="群发附件队列">${attachmentRows}</ul>` : '<p class="ws-broadcast-attachment-empty">尚未添加附件；纯文本群发仍可直接创建计划。</p>'}
      <div class="ws-broadcast-compose"><label>译为<select id="wsBroadcastLanguage">${languageOptions(b.targetLanguage || state.settings.sendLanguage || state.settings.targetLanguage, true)}</select></label><button class="btn small" data-ws-action="translate-broadcast" ${b.loading || !text(b.originalText) ? 'disabled' : ''}>${b.loading ? '处理中…' : '翻译预览'}</button><button class="btn small primary" data-ws-action="create-broadcast-plan" ${b.loading || b.uploading ? 'disabled' : ''}>创建群发计划</button></div>
      ${b.translatedText ? `<div class="ws-broadcast-preview"><small>译文预览 · ${esc(b.targetLanguage || '目标语言')}</small><p>${esc(b.translatedText)}</p></div>` : ''}
      ${b.error ? `<p class="ws-error-line">${esc(b.error)}</p>` : ''}
      ${b.plan ? `<div class="ws-broadcast-plan"><div class="ws-broadcast-plan-heading"><strong>发送队列 · ${esc(b.lastBatchId)}</strong><button class="btn small" data-ws-action="clear-broadcast-plan">清除视图</button></div>${planRows || '<p class="ws-muted">队列为空。</p>'}</div>` : ''}
    </section>`;
  }
  function renderWsExportCard() {
    const exportState = state.export || {};
    return `<section id="wsExportCard" class="ws-card ws-export-card" data-assist-section="export">
      <div class="ws-card-heading"><div><strong>导出全部 WS 数据</strong><span>联系人、客户、群组、成员、已保存消息、AI 分析、客户档案和媒体索引</span></div></div>
      <label class="ws-export-option"><input id="wsExportIncludeMedia" type="checkbox" ${exportState.includeMedia !== false ? 'checked' : ''}> 包含媒体元数据与下载索引（不打包本地二进制）</label>
      <p class="ws-muted">导出按当前账号隔离，服务端流式写出；前台 WS 页面保持原位，不会切换会话或滚动。</p>
      <button class="btn small primary ws-full-button" data-ws-action="export-all" ${exportState.running ? 'disabled' : ''}>${exportState.running ? '准备导出…' : '导出当前账号全部资料'}</button>
      ${exportState.lastFileName ? `<p class="ws-export-success">已生成：${esc(exportState.lastFileName)}</p>` : ''}
      ${exportState.error ? `<p class="ws-error-line">${esc(exportState.error)}</p>` : ''}
    </section>`;
  }
  async function syncGroupMonitorNative(profile, context = groupMonitorContext(), { explicitStart = false } = {}) {
    if (state.s5QaOffline || !window.zhikeDesktop?.ws || !isGroupMonitorAccount(context.accountId)) return { skipped: true };
    assertContext(context);
    if ((Array.isArray(profile?.targets) ? profile.targets : []).filter(item => item?.enabled).length > 500) {
      throw Object.assign(new Error('每个监测配置最多启用 500 个群组；本次配置未应用，原有效配置保持不变。'), { code: 'GROUP_MONITOR_TARGET_LIMIT' });
    }
    if (!collectionReady('groupMonitoring', context.accountId)) {
      if (!profile || !profile.enabled) return wsBridge(profile ? 'pause-group-monitor' : 'stop-group-monitor', context);
      return collectionBlockedResult(context.accountId);
    }
    if (profile?.enabled && collectionCapability(context.accountId).groupMonitor?.recoveryRequired !== false && !explicitStart) {
      return { pending: true, recoveryRequired: true };
    }
    const signature = JSON.stringify(profile ? {
      accountId: context.accountId,
      profileId: profile.id,
      enabled: Boolean(profile.enabled),
      intervalSec: Number(profile.pollIntervalSec || 45),
      targets: (Array.isArray(profile.targets) ? profile.targets : [])
        .filter(item => item?.enabled && hasGroupMonitorTargetGrant(item)).map(item => ({
        targetId: item.id,
        targetGrantEpoch: item.targetGrantEpoch,
        groupJid: item.groupJid,
        groupName: item.groupName,
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        channelName: item.channelName,
        groupFanType: item.groupFanType,
        enabled: true,
      })),
    } : { accountId: context.accountId, profileId: '', enabled: false });
    if (signature === groupMonitorNativeSignature) return { unchanged: true };
    try {
      if (!profile) {
        await wsBridge('stop-group-monitor', context);
        assertContext(context);
        groupMonitorNativeSignature = signature;
        return { stopped: true };
      }
      const config = JSON.parse(signature);
      const enabled = config.enabled && config.targets.length > 0;
      await wsBridge('configure-group-monitor', context, {
        profileId: config.profileId,
        intervalSec: config.intervalSec,
        enabled,
        targets: config.targets,
      });
      assertContext(context);
      await wsBridge(enabled ? 'start-group-monitor' : 'pause-group-monitor', context);
      assertContext(context);
      groupMonitorNativeSignature = signature;
      return { configured: true };
    } catch (error) {
      if (/collector|后台群组监控|尚未就绪|WS 账号/i.test(String(error?.message || ''))) return { pending: true };
      throw error;
    }
  }
  function updateGroupDiscoveryDom() {
    if (!ownsWorkspace()) return;
    const discovery = $('[data-ws-group-discovery]');
    if (discovery) {
      const message = groupDiscoveryMessage();
      if (discovery.textContent !== message) discovery.textContent = message;
    }
    const verification = $('[data-ws-group-verification-result]');
    if (verification) {
      const markup = renderGroupVerificationResult();
      if (verification.innerHTML !== markup) verification.innerHTML = markup;
    }
    const names = $('[data-ws-unverified-group-names]');
    if (names) {
      const markup = renderUnverifiedGroupNames();
      if (names.innerHTML !== markup) names.innerHTML = markup;
    }
    const structure = $('[data-ws-group-row-structure]');
    if (structure) {
      const current = structure.querySelector('details');
      const report = groupDiscoveryReport();
      if ((current?.dataset.wsStructureKey ?? 'null') !== JSON.stringify(report)) structure.innerHTML = renderGroupDiscoveryReport(report, current?.open);
    }
    const sync = $('[data-ws-group-directory-sync]');
    if (sync) {
      const markup = renderGroupDirectorySyncEvidence();
      if (sync.innerHTML !== markup) sync.innerHTML = markup;
    }
    const discover = $('[data-ws-action="group-monitor-discover"], [data-ws-action="group-directory-verify"]');
    if (discover) {
      const running = groupDiscoveryRunning();
      discover.disabled = groupDiscoveryActionDisabled(running);
      const label = groupDiscoveryActionLabel(running);
      if (discover.textContent !== label) discover.textContent = label;
      if (discover.disabled) discover.setAttribute('aria-disabled', 'true');
      else discover.removeAttribute('aria-disabled');
    }
  }
  function updateGroupMonitorDom() {
    if (!ownsWorkspace()) return;
    updateGroupDiscoveryDom();
    const catalogStatus = $('[data-ws-group-catalog-status]');
    if (catalogStatus && state.groupMonitor.catalogLoadedAt) {
      const page = wsWorkspacePageState();
      const status = groupCatalogStatus();
      if (!page.busy && !page.error && catalogStatus.textContent !== status) catalogStatus.textContent = status;
    }
    const card = $('#wsGroupMonitorCard');
    const body = card?.querySelector('[data-group-monitor-body]');
    if (body) body.innerHTML = renderGroupMonitorBody();
    const refresh = card?.querySelector('[data-ws-action="group-monitor-refresh"]');
    if (refresh) { refresh.disabled = Boolean(state.groupMonitor?.loading || state.groupMonitor?.busy); refresh.textContent = state.groupMonitor?.loading ? '刷新中…' : '刷新'; }
  }
  async function loadGroupMonitor(options = {}) {
    if (!isGroupMonitorAccount()) return;
    const background = options.background === true;
    const context = groupMonitorContext();
    const monitor = state.groupMonitor?.accountId === String(context.accountId)
      ? state.groupMonitor : (state.groupMonitor = createGroupMonitorState(context.accountId));
    // A slow sidecar response must not let the 15-second poller overlap and
    // apply an older profile/event snapshot after a newer one.
    if (monitor.loading || (background && monitor.busy)) return;
    let finishRead;
    const readComplete = monitor.readComplete = new Promise(resolve => { finishRead = resolve; });
    monitor.loading = true;
    monitor.catalogRefreshPending = false;
    const catalogAtStart = monitor.catalog;
    const hadLinkedDirectory = hasLinkedDirectory();
    let catalogRead = false;
    if (!background && !options.silent) { updateGroupMonitorDom(); render(); }
    try {
      const catalog = await api(`/api/ws/accounts/${encodeURIComponent(context.accountId)}/groups?status=active&limit=1000`, {}, context);
      assertContext(context);
      if (!Array.isArray(catalog?.groups)) throw new Error('本机群组目录暂不可读取。');
      if (monitor.catalog === catalogAtStart) {
        monitor.catalog = catalog.groups.filter(item => String(item?.accountId || '') === context.accountId);
        state.groupCatalog = monitor.catalog.slice(0, 1000);
        monitor.catalogLoadedAt = nowIso();
        monitor.catalogSync = catalog.sync || null;
        monitor.catalogError = '';
      } else {
        // A saved alias supersedes the catalog snapshot requested before it.
        monitor.catalogRefreshPending = true;
      }
      if (!state.s5QaOffline && state.wsWorkspaceView === 'groups') {
        try {
          const link = await api('/api/ws/linked-directory', {}, context);
          assertContext(context);
          const changed = JSON.stringify(monitor.linkedDirectory) !== JSON.stringify(link);
          monitor.linkedDirectory = link;
          void readAutomaticMembers();
          const becameLinked = !hadLinkedDirectory && hasLinkedDirectory();
          if (becameLinked) {
            const page = groupDirectoryState();
            page.groupFilters.identity = 'verified';
            page.page = 1;
          }
          if ((changed || becameLinked) && !document.activeElement?.matches('[data-directory-phone]')) render({skipNativeResize:true});
        } catch { /* The local catalog remains available offline. */ }
      }
      catalogRead = true;
      if (options.catalogOnly) return monitor;
      const list = await api('/api/ws/group-monitors/profiles', {}, context);
      assertContext(context);
      const profiles = Array.isArray(list.profiles) ? list.profiles : [];
      const profile = profiles.find(item => String(item.accountId) === String(context.accountId) && /^fixed-group-seat(?:-|$)/i.test(String(item.slotKey || ''))) || profiles.find(item => String(item.accountId) === String(context.accountId)) || null;
      if (!profile) {
        monitor.profile = null; monitor.health = null; monitor.events = []; monitor.error = ''; monitor.lastLoadedAt = nowIso();
      } else {
        const detail = await api(`/api/ws/group-monitors/${encodeURIComponent(profile.id)}`, {}, context);
        assertContext(context);
        const status = text(monitor.statusFilter || 'all') || 'all';
        const events = await api(`/api/ws/group-monitors/${encodeURIComponent(profile.id)}/events?status=${encodeURIComponent(status)}&limit=60`, {}, context);
        assertContext(context);
        monitor.profile = detail.profile || profile;
        monitor.health = detail.health || null;
        monitor.events = Array.isArray(events.events) ? events.events : [];
        monitor.error = '';
        monitor.lastLoadedAt = nowIso();
        if (background) await getHost()?.refreshState?.();
      }
      assertContext(context);
      await syncGroupMonitorNative(monitor.profile, context, { explicitStart: options.explicitMonitorStart === true });
    } catch (error) {
      if (contextCurrent(context)) {
        const message = String(error?.message || '固定群组监控暂时不可用').slice(0, 240);
        monitor.error = message;
        if (!catalogRead) monitor.catalogError = message;
      }
    } finally {
      finishRead();
      // Release only this request's lock so an old refresh cannot unlock a newer one.
      if (monitor.readComplete === readComplete) {
        monitor.readComplete = null;
        monitor.loading = false;
        if (state.groupMonitor === monitor && contextCurrent(context)) {
          updateGroupMonitorDom();
          if (!background && !options.silent) render();
          if (monitor.catalogRefreshPending && !monitor.busy) void loadGroupMonitor({ background: true, silent: true, catalogOnly: true });
          else if (options.catalogOnly && state.wsWorkspaceView === 'groups') render({ skipNativeResize: true });
        }
      }
    }
    return monitor;
  }
  async function createGroupMonitor() {
    if (!collectionReady('groupMonitoring')) return rejectCollectionAction();
    const context = groupMonitorContext();
    const monitor = state.groupMonitor;
    if (monitor.busy || monitor.loading) return;
    monitor.busy = true; updateGroupMonitorDom();
    try {
      await api('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ slotKey: 'fixed-group-seat', enabled: true, pollIntervalSec: 45 }) }, context);
      assertContext(context);
      await loadGroupMonitor();
      assertContext(context);
      toast('固定 WS 群组监控席位已创建');
    } catch (error) { if (!contextCurrent(context)) return; monitor.error = error.message || '固定席位创建失败'; toast(monitor.error, 'x'); }
    finally { monitor.busy = false; if (contextCurrent(context)) { updateGroupMonitorDom(); render(); } }
  }
  function resetGroupDiscovery({ retryOnReturn = false, keepVerification = false } = {}) {
    const monitor = state.groupMonitor;
    if (monitor && !keepVerification) monitor.latestVerification = null;
    if (!monitor?.discovery) return;
    if (retryOnReturn && groupDiscoveryInFlight(monitor.discovery)
      && automaticGroupDiscoveryAttempts.get(monitor.accountId) === monitor.discovery.attemptKey) automaticGroupDiscoveryAttempts.delete(monitor.accountId);
    clearTimeout(monitor.discovery.progressTimer);
    monitor.discovery = null;
  }
  function ownsGroupDiscoveryPage() {
    return monitorWorkspace && ownsWorkspace() && isGroupDiscoveryView(state.wsWorkspaceView) && !state.groupMonitorLoginVisible;
  }
  function leaveGroupDiscoveryPage(leavingWorkspace = false) {
    const monitor = state.groupMonitor;
    groupDiscoveryPageGeneration += 1;
    const checking = Boolean(groupDiscoveryReadinessCheck);
    groupDiscoveryReadinessCheck = null;
    if (!leavingWorkspace && monitor.discovery?.automaticVisit) {
      monitor.discovery.pageGeneration = groupDiscoveryPageGeneration;
      return checking;
    }
    const reading = groupDiscoveryInFlight(monitor.discovery);
    if (reading || monitor.discovery?.isVerification) resetGroupDiscovery({ retryOnReturn: true });
    else if (monitor.discovery) monitor.discovery.rowStructure = null;
    monitor.latestVerification = null;
    return checking || reading;
  }
  function groupDiscoveryViewNeedsReadiness(previousView, nextView) {
    if (!monitorWorkspace || previousView === nextView) return false;
    // The native route generation changes between both dedicated subpages.
    // Invalidate unfinished work even when the selected account stays put.
    const previousDiscovery = isGroupDiscoveryView(previousView);
    const interrupted = previousDiscovery && leaveGroupDiscoveryPage();
    return isGroupDiscoveryView(nextView) && (!previousDiscovery || interrupted);
  }
  function canAutomaticallyVerifyGroups(capability = collectionCapability()) {
    return monitorWorkspace && ownsWorkspace() && state.backgroundActive && !state.s5QaOffline
      && !state.groupMonitorLoginVisible && !state.networkStatus && isGroupMonitorAccount()
      && state.groupMonitor.accountId === String(state.activeAccountId) && capability.collectorState === 'running'
      && capability.automaticGroupIdentityVerification === true && capability.groupIdentityVerification === true
      && capability.groupDiscoveryReady === true && Boolean(capability.groupDiscoveryGeneration);
  }
  function finishAutomaticVerificationBatch(cycle, discovery) {
    if (discovery.automaticBatchHandled) return;
    discovery.automaticBatchHandled = true;
    cycle.key = groupDiscoveryAttemptKey(collectionCapability());
    const previousCount = cycle.committedKeys.size;
    if (discovery.receiptConfirmed) {
      for (const key of discovery.verifiedGroupKeys || []) cycle.committedKeys.add(key);
    }
    cycle.noProgress = cycle.committedKeys.size > previousCount ? 0 : cycle.noProgress + 1;
    cycle.retries = 0;
    cycle.done = !discovery.verification?.limited || cycle.noProgress >= 3;
    cycle.nextAt = Date.now() + (cycle.done ? 15000 : 2500);
    if (ownsGroupDiscoveryPage()) updateGroupDiscoveryDom();
  }
  function queueAutomaticVerification(capability) {
    const monitor = state.groupMonitor;
    let cycle = monitor.automaticVerification;
    if (!cycle || cycle.generation !== capability.groupDiscoveryGeneration) {
      cycle = monitor.automaticVerification = { generation: capability.groupDiscoveryGeneration, key: '', nextAt: 0, starts: [], committedKeys: new Set() };
    }
    if (cycle.running || groupDiscoveryInFlight(monitor.discovery) || groupDiscoveryInFlight(monitor.latestVerification)) return;
    const key = groupDiscoveryAttemptKey(capability);
    if (cycle.key !== key) {
      // Render revisions during an active sweep do not replenish its budget.
      if (!cycle.key || cycle.done) Object.assign(cycle, { noProgress: 0, retries: 0, done: false });
      cycle.key = key;
    }
    if (cycle.done) return;
    const now = Date.now();
    cycle.starts = cycle.starts.filter(time => now - time < 120000);
    const allowedAt = Math.max(cycle.nextAt, cycle.starts.length >= 6 ? cycle.starts[0] + 120000 : 0);
    clearTimeout(automaticVerificationTimer);
    if (allowedAt > now) {
      automaticVerificationTimer = setTimeout(queueAutomaticGroupDiscovery, allowedAt - now);
      return;
    }
    cycle.running = true;
    cycle.starts.push(now);
    cycle.nextAt = now + 2500;
    void discoverMonitorGroups({ automatic: true, verify: true }).then(discovery => {
      if (state.groupMonitor !== monitor || monitor.automaticVerification !== cycle) return;
      cycle.running = false;
      if (!canAutomaticallyVerifyGroups() || collectionCapability().groupDiscoveryGeneration !== cycle.generation) return;
      // Filter changes caused by this very visit can also publish a layout revision.
      // Coalesce them with this batch; a later page mutation will schedule a new one.
      if (discovery) cycle.key = groupDiscoveryAttemptKey(collectionCapability());
      if (discovery?.state === 'failed') {
        const retry = discovery.retryAutomatic === true && cycle.retries < 2;
        cycle.done = !retry;
        if (retry) { cycle.retries += 1; cycle.nextAt = Date.now() + (cycle.retries === 1 ? 2500 : 10000); }
      } else if (discovery?.state === 'awaiting-commit') {
        // The native batch result alone cannot advance an automatic sweep.
        // The matching transaction receipt, or its bounded timeout, re-arms it.
        return;
      } else if (discovery?.state === 'complete') {
        finishAutomaticVerificationBatch(cycle, discovery);
      } else {
        cycle.nextAt = Date.now() + 2500;
      }
      queueAutomaticGroupDiscovery();
    }).catch(() => {
      if (state.groupMonitor !== monitor || monitor.automaticVerification !== cycle) return;
      cycle.running = false;
      cycle.done = true;
      monitor.error = '自动核实暂时无法完成，可在群组管理中查看状态。';
      if (ownsGroupDiscoveryPage()) updateGroupMonitorDom();
    });
  }
  function queueAutomaticGroupDiscovery() {
    if ((!ownsGroupDiscoveryPage() && !canAutomaticallyVerifyGroups()) || !state.backgroundActive || state.s5QaOffline || automaticGroupDiscoveryQueued) return;
    automaticGroupDiscoveryQueued = true;
    queueMicrotask(() => {
      automaticGroupDiscoveryQueued = false;
      if (!state.backgroundActive || state.networkStatus || state.accountBusy || state.accountsLoading
        || state.busy.collector || state.groupMonitor.busy || groupDiscoveryReadinessCheck || groupDiscoveryRunning()) return;
      if (groupDiscoveryInFlight(state.groupMonitor.latestVerification)) return;
      const capability = collectionCapability();
      if (canAutomaticallyVerifyGroups(capability)) return queueAutomaticVerification(capability);
      if (!ownsGroupDiscoveryPage()) return;
      const attemptKey = groupDiscoveryAttemptKey(capability);
      if (capability.groupDiscoveryReady === true && attemptKey && automaticGroupDiscoveryAttempts.get(state.activeAccountId) !== attemptKey) {
        void discoverMonitorGroups({ automatic: true });
      }
    });
  }
  function groupDiscoveryAttemptKey(capability) {
    const { groupDiscoveryGeneration, groupDirectoryLayoutRevision } = capability;
    return groupDiscoveryGeneration ? `${groupDiscoveryGeneration}/${groupDirectoryLayoutRevision || 0}` : '';
  }
  async function refreshGroupDiscoveryReadiness() {
    const ownsRead = () => monitorWorkspace && ownsWorkspace() && !state.groupMonitorLoginVisible && state.backgroundActive && !state.s5QaOffline;
    if (!ownsRead() || !activeAccount() || state.accountBusy || state.accountsLoading || state.busy.collector) return;
    const context = groupMonitorContext();
    if (groupDiscoveryReadinessCheck?.accountId === context.accountId) return;
    const check = groupDiscoveryReadinessCheck = context;
    const baseline = activeAccount().collectionCapability;
    let verified = false;
    try {
      const result = await wsBridge('status', context, null, { rememberCapability: false });
      if (groupDiscoveryReadinessCheck !== check || !ownsRead() || !contextCurrent(context) || text(result?.accountId) !== context.accountId || !result?.collectionCapability) return;
      if (activeAccount().collectionCapability === baseline) updateAccountStatus(result);
      verified = true;
    } catch {
      // Foreground routing or a transient read error must leave a stale cached
      // readiness value unused. The current native event can still re-arm it.
    } finally {
      if (groupDiscoveryReadinessCheck === check) {
        groupDiscoveryReadinessCheck = null;
        if (verified) queueAutomaticGroupDiscovery();
      }
    }
  }
  function updateGroupDiscoveryProgressDeadline(discovery) {
    clearTimeout(discovery.progressTimer);
    if (!groupDiscoveryRunning() || state.groupMonitor.discovery !== discovery) return;
    discovery.progressTimer = setTimeout(() => {
      if (state.groupMonitor.discovery !== discovery) return;
      discovery.delayed = true;
      if (discovery.automaticVisit && discovery.state === 'awaiting-commit' && !discovery.receiptConfirmed) {
        const cycle = state.groupMonitor.automaticVerification;
        discovery.state = 'failed';
        discovery.error = '本次尚未收到群组目录的保存回执。';
        if (cycle?.generation === discovery.generation) {
          cycle.done = cycle.retries >= 2;
          if (!cycle.done) {
            cycle.retries += 1;
            cycle.nextAt = Date.now() + 10000;
            queueAutomaticGroupDiscovery();
          }
        }
      }
      updateGroupDiscoveryDom();
    }, 60000);
  }
  function applyGroupDiscoverySnapshot(discovery, snapshot) {
    const scanId = text(snapshot?.scanId);
    if (!scanId || scanId !== discovery.scanId || !['scanning', 'awaiting-commit', 'complete'].includes(snapshot.state)) return false;
    const phase = { scanning: 1, 'awaiting-commit': 2, complete: 3 };
    if (phase[snapshot.state] < phase[discovery.state]) return false;
    const observedRows = Number.isSafeInteger(snapshot.observedRows) && snapshot.observedRows >= 0 ? Math.min(50000, snapshot.observedRows) : null;
    const unidentifiedGroupRows = Number.isSafeInteger(snapshot.unidentifiedGroupRows) && snapshot.unidentifiedGroupRows >= 0
      ? Math.min(observedRows ?? 50000, snapshot.unidentifiedGroupRows) : null;
    const adapter = snapshot.adapter;
    const nextAdapter = adapter?.version === 1 ? {
      id: ['web-dom-controls', 'web-dom-group-search', 'web-dom-visible-list', 'web-dom-opened-group', 'web-dom-incremental-list'].includes(adapter.id) ? adapter.id : '',
      version: 1,
      locale: ['en', 'zh-hans', 'zh-hant', 'zh', 'es', 'pt', 'fr', 'de', 'other'].includes(adapter.locale) ? adapter.locale : 'unknown',
      edition: adapter.edition === 'business-observed' ? adapter.edition : 'unknown',
      layout: ['pane-side', 'semantic', 'none'].includes(adapter.layout) ? adapter.layout : 'none',
      evidence: ['dom-accessibility', 'dom-owned-jid'].includes(adapter.evidence) ? adapter.evidence : '',
      confidence: ['scope-verified', 'bounded-observation'].includes(adapter.confidence) ? adapter.confidence : '',
    } : discovery.adapter;
    const next = {
      state: snapshot.state, coverage: text(snapshot.coverage),
      verifiedGroupCount: Number.isSafeInteger(snapshot.verifiedGroupCount) && snapshot.verifiedGroupCount >= 0 ? snapshot.verifiedGroupCount : 0,
      hasUnidentifiedGroups: snapshot.hasUnidentifiedGroups === true, listReady: snapshot.listReady === true,
      observedRows, unidentifiedGroupRows,
      rowIdentityIssue: ['missing-field', 'unusable-field', 'conflicting'].includes(snapshot.rowIdentityIssue) ? snapshot.rowIdentityIssue : '',
      listRoot: ['none', 'pane-side', 'semantic'].includes(snapshot.listRoot) ? snapshot.listRoot : '',
      zeroReason: ['list-unavailable', 'no-rendered-rows', 'group-id-unverified', 'no-group-evidence'].includes(snapshot.zeroReason) ? snapshot.zeroReason : '',
      openedPane: ['not-checked', 'no-visible-pane', 'missing-header', 'missing-binding', 'conflicting-binding', 'verified'].includes(snapshot.openedPane) ? snapshot.openedPane : '',
    };
    const rowStructure = snapshot.state === 'complete' && snapshot.verifiedGroupCount === 0 && discovery.pageGeneration === groupDiscoveryPageGeneration
      ? normalizeGroupRowStructure(snapshot.rowStructure) : null;
    const verification = discovery.isVerification ? groupVerificationEvidence(snapshot) : null;
    if (Object.keys(next).every(key => discovery[key] === next[key]) && JSON.stringify(discovery.adapter) === JSON.stringify(nextAdapter)
      && JSON.stringify(discovery.rowStructure) === JSON.stringify(rowStructure) && JSON.stringify(discovery.verification) === JSON.stringify(verification)) return false;
    Object.assign(discovery, next, { delayed: false, adapter: nextAdapter, rowStructure, verification });
    updateGroupDiscoveryProgressDeadline(discovery);
    return true;
  }
  function normalizeGroupRowStructure(report) {
    if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
    const { sampledRows, truncated, neutralPeerRows, nestedPeerRows, conflictingPeerRows, outcome } = report;
    if (!Number.isInteger(sampledRows) || sampledRows < 1 || sampledRows > 6 || typeof truncated !== 'boolean'
      || ![neutralPeerRows, nestedPeerRows, conflictingPeerRows].every(count => Number.isInteger(count) && count >= 0 && count <= sampledRows)) return null;
    const expected = neutralPeerRows ? 'neutral-peer' : conflictingPeerRows ? 'conflict' : nestedPeerRows ? 'nested-peer-only' : 'no-peer-observed';
    if (outcome !== expected) return null;
    return { sampledRows, truncated, neutralPeerRows, nestedPeerRows, conflictingPeerRows, outcome };
  }
  const groupVerificationReasonLabels = {
    identityConflict: '聊天身份字段或字段归属存在冲突',
    actionUnconfirmed: '未确认已切换到候选行',
    paneUnconfirmed: '已选中候选行，聊天区与该行的对应关系未确认',
    identityMissing: '已选中候选行且聊天标题相符，缺少可信标识证据',
    evidenceUnstable: '已见标识证据，重复核对未稳定',
  };
  function groupVerificationReasons(verification) {
    return Object.entries(groupVerificationReasonLabels).filter(([code]) => verification?.reasons?.[code] > 0)
      .map(([code, label]) => [label, verification.reasons[code]]).sort((a, b) => b[1] - a[1]);
  }
  function groupVerificationEvidence(snapshot) {
    if (snapshot?.coverage !== 'page-list-limit' || !snapshot.verification) return null;
    const { visitedRows, unconfirmedTypeRows, unverifiedPaneRows, limited } = snapshot.verification;
    if (![visitedRows, unconfirmedTypeRows, unverifiedPaneRows, snapshot.verifiedGroupCount].every(count => Number.isInteger(count) && count >= 0 && count <= 24)
      || unverifiedPaneRows > visitedRows || snapshot.verifiedGroupCount > visitedRows || typeof limited !== 'boolean') return null;
    const totals = { visitedRows, unconfirmedTypeRows, unverifiedPaneRows, limited };
    const reasons = snapshot.verification.reasons;
    if (!reasons || typeof reasons !== 'object' || Array.isArray(reasons)) return totals;
    const counts = Object.entries(groupVerificationReasonLabels).map(([key]) => [key, reasons[key]]);
    if (counts.every(([, n]) => Number.isInteger(n) && n >= 0 && n <= unverifiedPaneRows)
        && counts.reduce((sum, [, n]) => sum + n, 0) === unverifiedPaneRows)
      totals.reasons = Object.fromEntries(counts);
    return totals;
  }
  function refreshCommittedGroupCatalog(payload) {
    if (state.s5QaOffline || !state.backgroundActive || payload?.captureKind !== 'group-catalog'
      || payload.modulePurpose !== GROUP_MONITOR_PURPOSE || payload.complete !== true
      || text(payload.accountId) !== state.activeAccountId || !isGroupMonitorAccount()) return;
    const monitor = state.groupMonitor;
    const discovery = monitor.discovery;
    const scanId = text(payload.scanId);
    if (discovery && scanId) {
      if (discovery.scanId === scanId) completeGroupDiscoveryFromReceipt(discovery);
      else if (!discovery.scanId && discovery.state === 'starting') {
        const receipts = discovery.pendingReceipts ||= new Set();
        receipts.add(scanId);
        if (receipts.size > 16) receipts.delete(receipts.values().next().value);
      }
    }
    if (monitor.loading || monitor.busy) monitor.catalogRefreshPending = true;
    else void loadGroupMonitor({ background: true, silent: true, catalogOnly: true });
    updateGroupDiscoveryDom();
  }
  function completeGroupDiscoveryFromReceipt(discovery) {
    if (discovery.pickerRows) {
      rememberLiveGroupRows(discovery, discovery.pickerRows);
      delete discovery.pickerRows;
    }
    discovery.receiptConfirmed = true;
    discovery.state = 'complete';
    discovery.delayed = false;
    updateGroupDiscoveryProgressDeadline(discovery);
    const cycle = state.groupMonitor.automaticVerification;
    if (discovery.automaticVisit && !cycle?.running && cycle?.generation === discovery.generation) {
      finishAutomaticVerificationBatch(cycle, discovery);
      queueAutomaticGroupDiscovery();
    }
  }
  function scopedUnverifiedGroupNames(value, truncated = false) {
    if (!Array.isArray(value) || !ownsGroupDiscoveryPage()
      || state.groupMonitorLoginVisible || state.networkStatus || !collectionReady('groupMonitoring')) return null;
    const names = new Set();
    for (const entry of value.slice(0, 30)) {
      if (typeof entry !== 'string') continue;
      const name = entry.trim();
      if (name && name.length <= 100 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name)) names.add(name);
    }
    return { unverifiedGroupNames: [...names], unverifiedGroupNamesTruncated: truncated === true };
  }
  function onGroupDiscoveryProgress(payload) {
    const discovery = state.groupMonitor.discovery;
    const snapshot = payload?.groupDiscovery;
    if (!(discovery?.automaticVisit ? canAutomaticallyVerifyGroups() : ownsGroupDiscoveryPage()) || state.busy.collector || !canDiscoverMonitorGroups() || !discovery
      || text(payload?.accountId) !== state.activeAccountId || !snapshot?.scanId
      || !['scanning', 'awaiting-commit', 'complete'].includes(snapshot.state)) return;
    const scanId = text(snapshot.scanId);
    const generation = payload.collectionCapability?.groupDiscoveryGeneration;
    if (generation != null && generation !== discovery.generation) return;
    if (discovery.scanId && discovery.scanId !== scanId) return;
    if (discovery.coverage === VERIFIED_VISIBLE_GROUP_COVERAGE && snapshot.coverage !== VERIFIED_VISIBLE_GROUP_COVERAGE) return;
    if (discovery.isVerification && !groupVerificationEvidence(snapshot)) return;
    const names = discovery.isVerification || snapshot.coverage === VERIFIED_VISIBLE_GROUP_COVERAGE ? null
      : scopedUnverifiedGroupNames(payload.unverifiedGroupNames, payload.unverifiedGroupNamesTruncated);
    const pickerRows = !discovery.isVerification && Array.isArray(payload.liveGroupRows) && payload.liveGroupRows.length <= 500
      && discovery.generation && generation === discovery.generation
      && collectionCapability().groupDiscoveryGeneration === discovery.generation
      && ['awaiting-commit', 'complete'].includes(snapshot.state) ? payload.liveGroupRows : null;
    if (!discovery.scanId && discovery.state === 'starting') {
      const pending = discovery.pendingProgress ||= new Map();
      pending.set(scanId, { snapshot, names: names ?? pending.get(scanId)?.names, pickerRows: pickerRows ?? pending.get(scanId)?.pickerRows });
      if (pending.size > 2) pending.delete(pending.keys().next().value);
      return;
    }
    if (pickerRows) {
      if (discovery.receiptConfirmed) rememberLiveGroupRows(discovery, pickerRows);
      else discovery.pickerRows = pickerRows;
    }
    const snapshotChanged = applyGroupDiscoverySnapshot(discovery, snapshot);
    if (names !== null) Object.assign(discovery, names);
    if (pickerRows && discovery.receiptConfirmed) updateGroupMonitorDom();
    else if (snapshotChanged || names !== null) updateGroupDiscoveryDom();
  }
  async function discoverMonitorGroups({ automatic = false, verify = false } = {}) {
    const context = groupMonitorContext();
    const automaticVisit = automatic && verify;
    const ownsRoute = () => automaticVisit ? canAutomaticallyVerifyGroups() : ownsGroupDiscoveryPage();
    if (!ownsRoute()) return;
    if (!isGroupMonitorAccount(context.accountId) || !canDiscoverMonitorGroups(context.accountId)) return rejectCollectionAction(context, 'groupMonitoring');
    const monitor = state.groupMonitor;
    if (state.networkStatus || state.accountBusy || state.busy.collector || monitor.busy || groupDiscoveryRunning()) return;
    const capability = collectionCapability();
    if (verify && ((!automaticVisit && !showingPendingGroupDirectory()) || capability.groupIdentityVerification !== true)) return;
    const generation = capability.groupDiscoveryGeneration;
    const attemptKey = groupDiscoveryAttemptKey(capability);
    const pageGeneration = groupDiscoveryPageGeneration;
    monitor.busy = true;
    monitor.error = '';
    resetGroupDiscovery({ keepVerification: !verify && !groupDiscoveryInFlight(monitor.latestVerification) });
    const discovery = monitor.discovery = { state: 'starting', scanId: '', attemptKey, generation, pageGeneration, automaticVisit, isVerification: verify, error: '' };
    if (verify) monitor.latestVerification = discovery;
    if (attemptKey) automaticGroupDiscoveryAttempts.set(context.accountId, attemptKey);
    const ownsScan = () => ownsRoute() && contextCurrent(context) && state.groupMonitor === monitor && monitor.discovery === discovery
      && (automaticVisit || groupDiscoveryPageGeneration === pageGeneration) && !state.networkStatus && !state.busy.collector && canDiscoverMonitorGroups(context.accountId)
      && collectionCapability().groupDiscoveryGeneration === generation && (!verify || collectionCapability().groupIdentityVerification === true);
    if (!automaticVisit || ownsGroupDiscoveryPage()) render();
    try {
      let result = verify ? await wsBridge('verify-group-identities', context, automaticVisit ? { automatic: true, groupDiscoveryGeneration: generation } : null, { rememberCapability: false })
        : await wsBridge('discover-group-filter', context, null, { rememberCapability: false });
      if (automatic && !verify && result?.reason === 'group-filter-interrupted' && ownsScan()) {
        await new Promise(resolve => setTimeout(resolve, 250));
        if (!ownsScan()) return;
        result = await wsBridge('discover-group-filter', context, null, { rememberCapability: false });
      }
      if (!ownsScan()) return;
      if (result?.collectionCapability && normalizeCollectionCapability(result.collectionCapability, GROUP_MONITOR_PURPOSE).groupDiscoveryGeneration !== generation) {
        if (automaticVisit) void refreshGroupDiscoveryReadiness();
        else updateAccountStatus(result);
        return;
      }
      const snapshot = result?.groupDiscovery;
      const visibleOnly = snapshot?.coverage === VERIFIED_VISIBLE_GROUP_COVERAGE;
      const verifiedCount = snapshot?.verifiedGroupCount;
      const verifiedGroupKeys = (visibleOnly || verify) && Array.isArray(result.groupConversations)
        ? new Set(result.groupConversations.map(discoveredGroupKey).filter(Boolean)) : null;
      const visibleCount = verifiedGroupKeys?.size || 0;
      if (!result?.supported || (visibleOnly && (!visibleCount || visibleCount !== verifiedCount))) {
        throw Object.assign(new Error(result?.error || '当前群组目录暂不可读取。'), {
          reason: result?.reason || (visibleOnly ? 'group-filter-unavailable' : ''),
          filterDiagnostic: result?.filterDiagnostic,
          filterToolbarDetail: !result?.supported ? result?.filterToolbarDetail : '',
          filterFailure: result?.filterFailure,
        });
      }
      if (visibleOnly && ['filter-bar-unverified', 'group-control-unavailable'].includes(result.filterDiagnostic)) {
        discovery.filterDiagnostic = result.filterDiagnostic;
      }
      if (verify && (!groupVerificationEvidence(snapshot) || !text(snapshot.scanId) || visibleCount !== verifiedCount
        || snapshot.state !== (verifiedCount ? 'awaiting-commit' : 'complete'))) {
        throw Object.assign(new Error('本次没有返回可确认的批量核实结果。'), { code: 'GROUP_IDENTITY_VERIFICATION_RESULT_MISSING' });
      }
      // Explicit visits surface verified groups only after the catalog receipt.
      const liveRows = (Array.isArray(result.groupConversations) ? result.groupConversations : [])
        .filter(row => row?.groupJid && discoveredGroupKey(row) === row.groupJid);
      if (!verify) rememberLiveGroupRows(discovery, liveRows);
      else {
        discovery.verifiedGroupKeys = verifiedGroupKeys;
        discovery.pickerRows = liveRows;
      }
      discovery.scanId = text(snapshot?.scanId);
      if (applyGroupDiscoverySnapshot(discovery, snapshot)) {
        const pending = discovery.pendingProgress?.get(discovery.scanId);
        if (!visibleOnly || pending?.snapshot.coverage === VERIFIED_VISIBLE_GROUP_COVERAGE) applyGroupDiscoverySnapshot(discovery, pending?.snapshot);
        if (!verify && pending?.pickerRows) discovery.pickerRows = pending.pickerRows;
        if (!visibleOnly && !verify) {
          const names = pending?.names ?? scopedUnverifiedGroupNames(result.unverifiedGroupNames, result.unverifiedGroupNamesTruncated);
          if (names) Object.assign(discovery, names);
        }
        if (discovery.pendingReceipts?.has(discovery.scanId)) completeGroupDiscoveryFromReceipt(discovery);
      } else {
        discovery.state = 'partial';
        discovery.coverage = text(result.coverage);
      }
      delete discovery.pendingProgress;
      delete discovery.pendingReceipts;
      if (monitor.loading) monitor.catalogRefreshPending = true;
      else await loadGroupMonitor({ silent: true, catalogOnly: true });
    } catch (error) {
      if (ownsScan()) {
        discovery.state = 'failed';
        delete discovery.pendingProgress;
        delete discovery.pendingReceipts;
        discovery.error = error.code === 'COLLECTOR_NOT_READY'
          ? '采集会话尚未就绪。请确认专用账号已登录，等待 WhatsApp 聊天列表加载。'
          : error.message;
        const reason = text(error.data?.reason || error.reason || error.code);
        if (automaticVisit) discovery.retryAutomatic = ['TIMEOUT', 'COLLECTOR_NOT_READY', 'group-filter-interrupted',
          'group-filter-unverified', 'group-filter-unavailable', 'GROUP_IDENTITY_VERIFICATION_RESULT_MISSING'].includes(reason);
        if (verify) {
          const failure = groupVerificationFailure(error.data?.filterFailure || error.filterFailure);
          const filterDetail = reason === 'group-filter-unavailable' ? groupFilterDiagnosticMessage(
            text(error.data?.filterDiagnostic || error.filterDiagnostic), text(error.data?.filterToolbarDetail || error.filterToolbarDetail)) : '';
          const failures = {
            GROUP_IDENTITY_VERIFICATION_UNAVAILABLE: '当前桌面或采集会话不支持批量逐群核实。',
            GROUP_IDENTITY_VERIFICATION_RESULT_MISSING: '本次没有返回可确认的批量核实结果。',
            COLLECTOR_NOT_READY: '专用采集会话尚未就绪。请在“群进出监测”继续采集。',
            UNSUPPORTED: '当前桌面版本不支持批量逐群核实。',
            TIMEOUT: '等待批量核实结果超时。',
            'group-filter-unavailable': '本次未找到可安全打开群聊的 WhatsApp 群组列表。',
            'group-filter-unverified': '本次未取得能确认 WhatsApp 群组列表或群聊归属的证据。',
            'group-filter-interrupted': '批量群组核实已中断。',
          };
          const message = filterDetail || failure?.message || (Object.hasOwn(failures, reason) ? failures[reason] : '本次未能完成批量群组核实。');
          if (failure) discovery.failure = { ...failure, message };
          discovery.error = `${message}${failure?.retryHint || ''}本机已保存的群组仍可查看。`;
        } else if (reason === 'group-filter-unavailable') {
          const diagnostic = text(error.data?.filterDiagnostic || error.filterDiagnostic);
          const toolbarDetail = text(error.data?.filterToolbarDetail || error.filterToolbarDetail);
          const detail = groupFilterDiagnosticMessage(diagnostic, toolbarDetail);
          const canSelectGroupView = diagnostic === 'filter-bar-unverified'
            && ['toolbar-not-found', 'control-family-unverified', 'active-unobserved'].includes(toolbarDetail);
          const nextStep = canSelectGroupView
            ? '可在“打开监测账号页面”中点顶栏的“群组”，看到“搜索群组对话”后，收起页面并继续采集。' : '';
          discovery.error = `本次未能读取 WhatsApp 群组筛选。${detail}${nextStep}本机群组目录仍可查看。`;
        } else if (reason === 'group-filter-unverified') {
          discovery.error = '未能核实 WhatsApp 的群组筛选状态。本机群组目录仍可查看。';
        } else if (reason === 'group-filter-interrupted') {
          discovery.error = `WhatsApp 群组筛选读取中断，可点击“${groupDiscoveryActionLabel()}”重试。`;
        }
        updateGroupDiscoveryProgressDeadline(discovery);
      }
    } finally {
      monitor.busy = false;
      if (!ownsScan() && state.groupMonitor === monitor && monitor.discovery === discovery && groupDiscoveryInFlight(discovery))
        resetGroupDiscovery({ retryOnReturn: true });
      if (state.groupMonitor === monitor && ownsGroupDiscoveryPage()) {
        if (monitor.catalogRefreshPending && !monitor.loading) void loadGroupMonitor({ background: true, silent: true, catalogOnly: true });
        render();
      }
      if (state.groupMonitor === monitor && (ownsGroupDiscoveryPage() || automaticVisit)) queueAutomaticGroupDiscovery();
    }
    if (ownsScan()) return discovery;
  }
  async function addGroupMonitorTarget(selectedGroup = null) {
    if (!collectionReady('groupMonitoring')) return rejectCollectionAction();
    const context = groupMonitorContext();
    const monitor = state.groupMonitor;
    if (monitor.busy || monitor.loading) return;
    const generation = monitor.liveGeneration;
    const rawJid = text(selectedGroup?.groupJid || monitor.draftJid);
    const groupName = text(selectedGroup?.groupName || monitor.draftName);
    const groupJid = rawJid.toLocaleLowerCase();
    if (!/@g\.us$/i.test(groupJid)) {
      monitor.error = '请输入 WhatsApp 群组 JID（格式：数字或群组标识@g.us）。';
      updateGroupMonitorDom();
      return;
    }
    monitor.busy = true;
    monitor.error = '';
    updateGroupMonitorDom();
    try {
      if (!monitor.profile) {
        const created = await api('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ slotKey: 'fixed-group-seat', enabled: true, pollIntervalSec: 45 }) }, context);
        assertContext(context);
        if (!created.profile?.id || String(created.profile.accountId) !== context.accountId) throw new Error('暂时无法确认此账号的监测配置，请刷新后重试。');
        monitor.profile = created.profile;
      }
      if (selectedGroup && (!generation || monitor.liveGeneration !== generation || !groupMonitorDiscoveredGroups().some(group => group.groupJid === groupJid)))
        throw new Error('当前采集会话已改变，请从新会话识别到的群组中重新选择。');
      await api(`/api/ws/group-monitors/${encodeURIComponent(monitor.profile.id)}/targets/scan`, {
        method: 'POST',
        body: JSON.stringify({ targets: [{ groupJid, groupName: groupName || groupJid, sourceId: text(selectedGroup?.sourceId) || 'manual-ws-monitor', channelId: text(selectedGroup?.channelId || selectedGroup?.sourceId), sourceName: text(selectedGroup?.sourceName), channelName: text(selectedGroup?.channelName), groupFanType: text(selectedGroup?.groupFanType), enabled: true }] }),
      }, context);
      assertContext(context);
      monitor.draftJid = '';
      monitor.draftName = '';
      monitor.draftSelectedJid = '';
      await loadGroupMonitor();
      assertContext(context);
      toast('监测群组已添加');
    } catch (error) {
      if (!contextCurrent(context)) return;
      monitor.error = error.message || '监测群组添加失败';
      toast(monitor.error, 'x');
    } finally {
      monitor.busy = false;
      if (contextCurrent(context)) {
        if (monitor.catalogRefreshPending && !monitor.loading) void loadGroupMonitor({ background: true, silent: true, catalogOnly: true });
        updateGroupMonitorDom();
        render();
      }
    }
  }
  async function addSelectedGroupMonitorTarget() {
    const monitor = state.groupMonitor;
    if (monitor.busy || monitor.loading) return;
    const groupJid = text($('#wsGroupMonitorPicker')?.value);
    const selectedGroup = groupMonitorDiscoveredGroups().find(item => item.groupJid.toLocaleLowerCase() === groupJid.toLocaleLowerCase());
    if (!selectedGroup) {
      monitor.error = '请先登录 WS 并从当前群组列表选择一个群组。';
      updateGroupMonitorDom();
      return;
    }
    return addGroupMonitorTarget(selectedGroup);
  }
  async function toggleGroupMonitor(enabled) {
    if (enabled && !collectionReady('groupMonitoring')) return rejectCollectionAction();
    const context = groupMonitorContext();
    const monitor = state.groupMonitor;
    if (!monitor.profile || monitor.busy || monitor.loading) return;
    monitor.busy = true; updateGroupMonitorDom();
    try {
      await api(`/api/ws/group-monitors/${encodeURIComponent(monitor.profile.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }, context);
      assertContext(context);
      await loadGroupMonitor({ explicitMonitorStart: enabled });
      assertContext(context);
      toast(enabled ? '已保存监测启用设置' : '群组监控已暂停');
    } catch (error) { if (!contextCurrent(context)) return; monitor.error = error.message || '群组监控状态保存失败'; toast(monitor.error, 'x'); }
    finally { monitor.busy = false; if (contextCurrent(context)) { updateGroupMonitorDom(); render(); } }
  }
  async function toggleGroupMonitorTarget(element) {
    const context = groupMonitorContext();
    const monitor = state.groupMonitor;
    const targetId = text(element?.dataset?.targetId);
    const enabled = element?.dataset?.enabled !== 'true';
    if (enabled && !collectionReady('groupMonitoring')) return rejectCollectionAction();
    if (!monitor.profile || !targetId || monitor.busy || monitor.loading) return;
    monitor.busy = true; updateGroupMonitorDom();
    try {
      await api(`/api/ws/group-monitors/${encodeURIComponent(monitor.profile.id)}/targets/${encodeURIComponent(targetId)}/${enabled ? 'enable' : 'disable'}`, { method: 'POST', body: JSON.stringify({}) }, context);
      assertContext(context);
      await loadGroupMonitor();
      assertContext(context);
    } catch (error) { if (!contextCurrent(context)) return; monitor.error = error.message || '群组监控目标保存失败'; toast(monitor.error, 'x'); }
    finally { monitor.busy = false; if (contextCurrent(context)) { updateGroupMonitorDom(); render(); } }
  }
  async function resolveGroupMonitorEvent(element, action = 'resolve') {
    const context = groupMonitorContext();
    const monitor = state.groupMonitor;
    const eventId = text(element?.dataset?.eventId);
    if (!monitor.profile || !eventId || monitor.busy || monitor.loading) return;
    const event = (monitor.events || []).find(item => String(item.id) === eventId);
    if (!event || (action !== 'ignore' && groupEventCrmReadOnly(event))) return;
    const selected = $$('[data-group-monitor-customer]').find(node => String(node.dataset.groupMonitorCustomer || '') === eventId)?.value || '';
    if (action !== 'ignore' && !selected) { toast('请选择客户中心中已有的客户。', 'x'); return; }
    monitor.busy = true; updateGroupMonitorDom();
    try {
      await api(`/api/ws/group-monitors/${encodeURIComponent(monitor.profile.id)}/events/${encodeURIComponent(eventId)}/resolve`, { method: 'POST', body: JSON.stringify(action === 'ignore' ? { action: 'ignore', reason: '人工忽略' } : { customerId: selected, lock: true }) }, context);
      assertContext(context);
      await loadGroupMonitor();
      assertContext(context);
      toast(action === 'ignore' ? '事件已忽略' : '已关联现有客户并写入群组关系');
    } catch (error) { if (!contextCurrent(context)) return; monitor.error = error.message || '群组事件处理失败'; toast(monitor.error, 'x'); }
    finally { monitor.busy = false; if (contextCurrent(context)) { updateGroupMonitorDom(); render(); } }
  }
  function groupExclusionsVisible() {
    return monitorWorkspace && ['group-monitor', 'settings'].includes(state.wsWorkspaceView);
  }
  async function groupExclusionAction(action, element) {
    if (!groupExclusionsVisible()) return;
    const list = state.groupExclusions;
    if (list.busy) return;
    if (action === 'pick') return $('#wsGroupExclusionFile')?.click();
    if (action === 'page') { list.page = Number(element?.dataset.page) || 1; render(); return; }
    if (action === 'cancel') { list.pending = null; list.error = ''; render(); return; }
    const id = element?.dataset?.exclusionId;
    if (action === 'remove' && (!id || !confirm('移除此白名单号码？后续确认的进退群事件可更新客户状态。'))) return;
    if (action === 'confirm' && !list.pending?.report?.added) return;
    if (action === 'add' && !text(list.drafts.phone)) { list.error = '请输入号码。'; render(); return; }
    list.busy = true;
    list.error = '';
    render();
    try {
      if (action === 'remove') {
        const result = await api('/api/ws/group-exclusions/' + encodeURIComponent(id), { method: 'DELETE' });
        list.audit = Array.isArray(result.audit) ? result.audit : [];
        list.entries = list.entries.filter(entry => String(entry.id) !== String(id));
        toast('已移除白名单号码');
      } else if (action === 'add' || action === 'confirm') {
        const entries = action === 'add' ? [{ ...list.drafts }] : list.pending.entries;
        const result = await api('/api/ws/group-exclusions', { method: 'POST', body: JSON.stringify({ entries }) });
        list.audit = Array.isArray(result.audit) ? result.audit : [];
        if (action === 'add' && !result.added) throw new Error(result.duplicates ? '该号码已在白名单中。' : '号码格式无效。');
        const updated = new Map(list.entries.map(entry => [entry.id, entry]));
        for (const entry of result.entries || []) updated.set(entry.id, entry);
        list.entries = [...updated.values()].sort((a, b) => a.phone.localeCompare(b.phone));
        if (action === 'add') list.drafts = {};
        else list.pending = null;
        toast(`已新增 ${Number(result.added) || 0} 条，重复 ${Number(result.duplicates) || 0} 条，无效 ${Number(result.invalid) || 0} 条`);
      } else if (action === 'refresh') {
        list.read = api('/api/ws/group-exclusions');
        const result = await list.read;
        list.entries = Array.isArray(result.entries) ? result.entries : [];
        list.audit = Array.isArray(result.audit) ? result.audit : [];
      }
    } catch (error) {
      list.error = error.message || '白名单保存或读取失败。';
    } finally {
      list.read = null;
      list.busy = false;
      if (groupExclusionsVisible()) render();
    }
  }
  async function previewGroupExclusions(file) {
    if (!file || !groupExclusionsVisible()) return;
    const list = state.groupExclusions;
    if (list.read) {
      // A file picker opened before Refresh may return while the whitelist
      // read is pending. Preview against the loaded list instead of dropping it.
      await list.read.catch(() => {});
      if (!ownsWorkspace() || !groupExclusionsVisible()) return;
    }
    if (list.busy) return;
    list.busy = true;
    list.error = '';
    list.pending = null;
    render();
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('请选择 10 MB 以内的文件。');
      let tables;
      if (/\.csv$/i.test(file.name)) {
        tables = [{ rows: await getHost().parseCsvFile(file) }];
      } else if (/\.xls[xm]?$/i.test(file.name) && window.zhikeAI?.parseExcel) {
        const workbook = await window.zhikeAI.parseExcel({ bytes: await file.arrayBuffer() });
        tables = workbook?.tables || [];
      } else throw new Error('请选择 CSV 文件或使用桌面版读取 Excel 文件。');
      const entries = businessPages.groupExclusionRows(tables);
      if (!entries.length || entries.length > 10000) throw new Error('每批需要 1 到 10000 条白名单联系人。');
      const report = await api('/api/ws/group-exclusions', { method: 'POST', body: JSON.stringify({ entries, preview: true }) });
      list.pending = { fileName: file.name, entries, report };
    } catch (error) {
      list.error = error.message || '白名单文件读取失败。';
    } finally {
      list.busy = false;
      if (groupExclusionsVisible()) render();
    }
  }
  function wsBackgroundStatus() {
    if (state.s5QaOffline) return { label: S5_QA_OFFLINE_LABEL, tone: 'idle' };
    if (state.networkStatus) return { label: workspaceConnectionLabel(), tone: state.networkStatus === 'checking' ? 'waiting' : 'blocked' };
    const capability = collectionCapability();
    if (capability.state !== 'available') return { label: '后台采集不可用', tone: 'blocked', code: COLLECTION_CAPABILITY_BLOCKED };
    return {
      label: collectorStatusLabel(capability),
      tone: capability.collectorState === 'running' ? 'running' : capability.collectorState === 'error' ? 'blocked' : capability.collectorState === 'paused' ? 'idle' : 'waiting',
    };
  }
  function updateStatusDom() {
    if (!ownsWorkspace()) return;
    const backgroundStatus = $('.ws-chat-background-status');
    if (backgroundStatus) {
      const current = wsBackgroundStatus();
      if (backgroundStatus.textContent !== current.label) backgroundStatus.textContent = current.label;
      if (backgroundStatus.dataset.tone !== current.tone) backgroundStatus.dataset.tone = current.tone;
      const capability = collectionCapability();
      backgroundStatus.dataset.collectionCapability = capability.state;
      backgroundStatus.title = state.s5QaOffline || state.networkStatus ? current.label : capability.state === 'available' ? capability.reason : collectionBlockedResult().error;
      backgroundStatus.setAttribute?.('aria-label', state.s5QaOffline || state.networkStatus || capability.state === 'available' ? current.label : collectionBlockedResult().error);
    }
    const badge = $('#wsStatusBadge');
    if (badge) {
      const status = workspaceConnectionLabel() || state.wsStatus;
      if (badge.textContent !== status) badge.textContent = status;
      if (badge.dataset.status !== status) badge.dataset.status = status;
      const errorCategory = state.wsErrorCategory || '';
      if (badge.dataset.errorCategory !== errorCategory) badge.dataset.errorCategory = errorCategory;
    }
    const detail = $('#wsStatusDetail');
    const statusDetail = workspaceConnectionLabel() || state.wsDetail || (state.wsStatus === '已连接' ? '已通过页面结构确认 WS 主界面；未读取 Cookie 或消息正文。' : '请在中栏自行完成扫码或登录。');
    if (detail) {
      if (detail.textContent !== statusDetail) detail.textContent = statusDetail;
      if (detail.title !== statusDetail) detail.title = statusDetail;
    }
  }
  function updateAiBackgroundErrorDom() {
    const node = $('#wsAiBackgroundError');
    if (!node) return;
    const message = String(state.aiBackgroundError || '').trim();
    node.hidden = !message;
    const textNode = node.querySelector('[data-ws-ai-error-text]');
    if (textNode) textNode.textContent = message;
  }
  function setStatus(status, detail = '') {
    if (state.s5QaOffline) return;
    state.wsStatus = status || '未连接';
    state.wsDetail = detail;
    if (!['连接失败', '会话过期'].includes(state.wsStatus)) state.wsErrorCategory = '';
    updateStatusDom();
  }
  function classifyWsError(error) {
    const supplied = text(error?.errorCategory || error?.category || '');
    if (['unpaired', 'network', 'session-expired', 'structure-changed', 'service'].includes(supplied)) return supplied;
    const message = text(error?.message || error).toLocaleLowerCase();
    if (/qr|scan|扫码|配对|pair|login|登录|未连接/.test(message)) return 'unpaired';
    if (/network|net::|offline|dns|timeout|超时|网络|断开/.test(message)) return 'network';
    if (/expired|session|logout|过期|会话/.test(message)) return 'session-expired';
    if (/selector|dom|structure|页面结构|未识别|元素/.test(message)) return 'structure-changed';
    return 'service';
  }
  function wsErrorDetail(error, fallback = 'WS 服务暂时不可用，请稍后重试。') {
    const category = classifyWsError(error);
    const labels = { unpaired: 'WS 尚未配对或等待登录', network: 'WS 网络连接异常', 'session-expired': 'WS 会话已过期', 'structure-changed': 'WS 页面结构变化，暂时无法识别', service: 'WS 服务异常' };
    state.wsErrorCategory = category;
    return `${labels[category] || labels.service}：${text(error?.message || error?.error || fallback).slice(0, 180)}`;
  }
  function queueResizeWsView() {
    if (!state.active || resizeFramePending) return;
    resizeFramePending = true;
    requestAnimationFrame(() => {
      resizeFramePending = false;
      void resizeWsView();
    });
  }
  async function resizeWsView() {
    if (!ownsWorkspace() || !activeAccount()) return;
    const bounds = boundsForBrowserView();
    if (bounds.hidden && !lastResizeGeometry) return;
    const signature = JSON.stringify(bounds);
    if (signature === lastResizeBounds && !resizeInFlight) return;
    // Scrollbars and fractional layout rounding can move the host by a pixel
    // while the shell settles. Do not send a native resize for these cosmetic
    // changes; repeated 1px bridge calls are what make the embedded WS page
    // appear to shiver during polling and scrolling.
    if (!bounds.hidden && lastResizeGeometry &&
      Math.abs(bounds.x - lastResizeGeometry.x) < 2 &&
      Math.abs(bounds.y - lastResizeGeometry.y) < 2 &&
      Math.abs(bounds.width - lastResizeGeometry.width) < 2 &&
      Math.abs(bounds.height - lastResizeGeometry.height) < 2 &&
      !resizeInFlight) return;
    if (resizeInFlight) { resizePending = true; return; }
    resizeInFlight = true;
    resizePending = false;
    lastResizeBounds = signature;
    lastResizeGeometry = bounds.hidden ? null : { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    try { await wsBridge(bounds.hidden ? 'hide' : 'resize'); }
    catch { /* a transient bridge failure is retried on the next layout change */ }
    finally {
      resizeInFlight = false;
      if (resizePending && state.active) {
        resizePending = false;
        const nextSignature = JSON.stringify(boundsForBrowserView());
        if (nextSignature !== lastResizeBounds) queueResizeWsView();
      }
    }
  }
  async function probeRecoveredNetwork() {
    if (state.s5QaOffline) return;
    const generation = ++networkProbeGeneration;
    const shouldProbe = state.backgroundActive && activeAccount();
    state.networkStatus = shouldProbe ? 'checking' : '';
    render();
    if (!shouldProbe) return;
    const context = captureContext('');
    try {
      const result = await wsBridge('probe', context);
      if (generation !== networkProbeGeneration || !contextCurrent(context)) return;
      const trusted = String(result?.accountId || '') === context.accountId && result.status && result.status !== '连接失败'
        && (!monitorWorkspace || (result.connectionVerified === true && result.status === '已连接'));
      if (!trusted) return;
      state.networkStatus = '';
      updateAccountStatus(result);
      if (monitorWorkspace) queueAutomaticGroupDiscovery();
      else if (result.status === '已连接') void refreshCollectionSummary({ background: true });
    } catch {
      // The connection stays unverified until a scoped probe succeeds.
    } finally {
      if (generation === networkProbeGeneration) {
        if (state.networkStatus === 'checking') state.networkStatus = state.backgroundActive && activeAccount() ? 'unverified' : '';
        render();
      }
    }
  }
  async function connectionAction(action) {
    if (state.s5QaOffline || state.busy.connection) return;
    const opensForeground = FOREGROUND_PRESENTATION_ACTIONS.has(action);
    ++state.connectionAttemptGeneration;
    const stopAfterAction = action === 'close';
    state.busy.connection = true;
    let context = null;
    try {
      const restarted = opensForeground ? startBackgroundRuntime() : false;
      if (restarted && !state.accounts.length) await loadAccounts();
      if (state.s5QaOffline) return;
      // A deliberate Close is the user's cancellation boundary, not a
      // best-effort consequence of a successful native response. Stop model
      // work and timers before awaiting WebView2 so a slow/failed bridge can
      // never leave the old account writing in the background.
      if (stopAfterAction) {
        stopBackgroundRuntime();
        state.busy.connection = true;
      }
      context = captureContext('');
      const result = await wsBridge(action, context, null, { present: opensForeground });
      assertContext(context);
      if (state.s5QaOffline) return;
      if (opensForeground && ownsWorkspace() && state.wsWorkspaceView === 'chat') {
        rememberForegroundAccount(context.accountId);
        ordinaryPresentationAccount = context.accountId;
      }
      state.error = '';
      setStatus(result.status || (action === 'reconnect' ? '正在重连' : action === 'close' ? '未连接' : '等待登录'), result.detail || '');
      if (action === 'close') { ordinaryPresentationAccount = ''; toast('WS 页面已关闭，本地业务记录仍保留'); }
      else if (result.isolatedPreview === true) toast(result.detail);
      else if (action === 'probe') toast('WS 登录状态已重新检测');
      else toast('WS 页面已打开，请自行扫码或登录');
      if (!stopAfterAction && state.backgroundActive) {
        // A connected account may already have direct-chat rows in the local
        // inventory.  Do not use that as a reason to skip discovery: group
        // rows are exposed through the separate groupConversations stream and
        // must be refreshed after login/reload as well.  The previous
        // `!state.conversations.length` guard left the group picker stale (or
        // empty) whenever the account had any existing customer chats.
        if (state.wsStatus === '已连接' || result.status === '已连接') await loadConversations();
        void refreshCollectionSummary({ background: true });
      }
    } catch (error) {
      if (!state.s5QaOffline && (!context || contextCurrent(context))) { const detail = wsErrorDetail(error); setStatus(classifyWsError(error) === 'session-expired' ? '会话过期' : classifyWsError(error) === 'unpaired' ? '等待登录' : '连接失败', detail); toast(detail, 'x'); }
    } finally {
      if (!context || contextCurrent(context)) { state.busy.connection = false; render(); }
      if (stopAfterAction) stopBackgroundRuntime();
    }
  }

  async function loadConversations() {
    if (monitorWorkspace || !state.activeAccountId) return;
    const sequence = ++loadSequence;
    const accountId = String(state.activeAccountId || 'default');
    const context = captureContext('');
    state.loading = true;
    state.error = '';
    render();
    try {
      const [result, runResult, alertResult, aiQueueResult] = await Promise.all([
        loadAllConversationPages(context),
        api('/api/ws/collection-runs', {}, context).catch(() => null),
        api('/api/ws/followup-alerts?limit=8', {}, context).catch(() => null),
        api('/api/ws/ai-jobs?limit=20', {}, context).catch(() => null),
      ]);
      if (sequence !== loadSequence || !contextCurrent(context)) return;
      state.summaryLoaded = { collection: Boolean(runResult), followups: Boolean(alertResult), ai: Boolean(aiQueueResult?.stats) };
      state.collectionRun = runResult?.run || null;
      state.followupAlerts = alertResult?.alerts || [];
      if (aiQueueResult?.stats) { assertContext(context); state.aiQueueStats = aiQueueResult.stats; }
      applyConversationInventory(result, accountId);
      mergeDiscoveredGroupRows(result.groupConversations);
      const previousConversationId = String(state.currentConversationId || '');
      if (state.conversationSelectionManual && !state.conversations.some(item => String(item.id) === previousConversationId)) state.conversationSelectionManual = false;
      selectLocalConversation(resolveInitialConversationId(state.conversations, previousConversationId, state.conversationSelectionManual || state.customerQaWorkspace));
      if (state.currentConversationId) await loadConversationData(state.currentConversationId, false, { ...context, conversationId: String(state.currentConversationId) });
      else if (previousConversationId) await loadConversationData('', false, { ...context, conversationId: '' });
      assertContext(context);
      state.lastLoadedAt = nowIso();
    } catch (error) {
      if (sequence === loadSequence && contextCurrent(context)) state.error = error.message;
    } finally {
      if (sequence === loadSequence && contextCurrent(context)) { state.loading = false; render(); }
    }
  }
  function currentConversationRefreshSignature(conversation = activeConversation()) {
    if (!conversation) return '';
    const data = conversation.data || {};
    return [
      conversation.id,
      conversation.updatedAt || conversation.updated_at,
      conversation.lastMessageAt,
      conversation.lastMessageText,
      conversation.collectionStatus,
      data.historyLoaded === true ? '1' : '0',
      data.historyStale === true ? '1' : '0',
      Number(data.historyMessageCount || 0),
      Number(data.directionCaptureVersion || 0),
      Number(data.directionVersion || 0),
      text(data.historyFingerprint),
      text(data.lastMessageFingerprint),
    ].join('\u0001');
  }
  function aiQueueSignature(stats = state.aiQueueStats) {
    return stats ? [stats.queued, stats.running, stats.retryable, stats.completed, stats.failed, stats.deadLetter, stats.retryCount, stats.total].join('\u0001') : '';
  }
  function captureWorkbenchScroll() {
    return ['.ws-session-list', '.ws-message-list', '.ws-assist-panel', '.ws-center-panel'].map(selector => {
      const node = $(selector);
      if (!node) return null;
      const maxTop = Math.max(0, Number(node.scrollHeight || 0) - Number(node.clientHeight || 0));
      const maxLeft = Math.max(0, Number(node.scrollWidth || 0) - Number(node.clientWidth || 0));
      return {
        selector,
        top: Number(node.scrollTop || 0),
        left: Number(node.scrollLeft || 0),
        // Preserve a pane that was pinned to its end when new cards/messages
        // are added. Keeping the bottom anchor avoids the thumb jumping when
        // the right assistant panel grows during AI/collector updates.
        atBottom: maxTop > 0 && maxTop - Number(node.scrollTop || 0) < 8,
        atRight: maxLeft > 0 && maxLeft - Number(node.scrollLeft || 0) < 8,
      };
    }).filter(Boolean);
  }
  function restoreWorkbenchScroll(positions) {
    for (const position of positions) {
      const node = $(position.selector);
      if (!node) continue;
      const hasTopMetrics = Number.isFinite(Number(node.scrollHeight)) && Number.isFinite(Number(node.clientHeight));
      const hasLeftMetrics = Number.isFinite(Number(node.scrollWidth)) && Number.isFinite(Number(node.clientWidth));
      const maxTop = hasTopMetrics ? Math.max(0, Number(node.scrollHeight) - Number(node.clientHeight)) : Math.max(0, Number(position.top) || 0);
      const maxLeft = hasLeftMetrics ? Math.max(0, Number(node.scrollWidth) - Number(node.clientWidth)) : Math.max(0, Number(position.left) || 0);
      const targetTop = position.atBottom && hasTopMetrics ? maxTop : Math.min(Math.max(0, position.top), maxTop);
      const targetLeft = position.atRight && hasLeftMetrics ? maxLeft : Math.min(Math.max(0, position.left), maxLeft);
      // Assign only when the clamped target differs. A no-op write still emits
      // scroll events in some WebView2 builds and can make the thumb flash.
      if (Math.abs(Number(node.scrollTop || 0) - targetTop) > 0.5) node.scrollTop = targetTop;
      if (Math.abs(Number(node.scrollLeft || 0) - targetLeft) > 0.5) node.scrollLeft = targetLeft;
    }
  }
  function renderPreservingScroll() {
    const positions = captureWorkbenchScroll();
    // Restore before the browser's next paint. Waiting for requestAnimationFrame
    // leaves a blank/top-of-panel frame and lets the global scroll coordinator
    // restore a competing position.
    render();
    restoreWorkbenchScroll(positions);
  }
  async function refreshSelectedConversationState(context, expectedConversationId, previousConversationSignature, previousQueueSignature) {
    const conversationId = String(expectedConversationId || '');
    if (conversationId !== String(state.currentConversationId || '')) return;
    const current = activeConversation();
    if (!conversationId || !current) return;
    const currentSignature = currentConversationRefreshSignature(current);
    const expectedMessages = Number(current.data?.historyMessageCount || 0);
    const messagesChanged = currentSignature !== previousConversationSignature || (expectedMessages > 0 && expectedMessages !== Number(state.historyCoverage.loaded || 0));
    const analysisChanged = aiQueueSignature() !== previousQueueSignature || state.analysisRefreshPending.has(conversationId);
    if (!messagesChanged && !analysisChanged) return;
    const selectedContext = { ...context, conversationId };
    const [messageHistory, analyses] = await Promise.all([
      messagesChanged ? loadAllConversationMessages(conversationId, selectedContext) : Promise.resolve(null),
      analysisChanged ? api(`/api/ws/analyses?conversationId=${encodeURIComponent(conversationId)}&limit=1${reviewScopeQuery(manualAnalysisCoverage(current))}`, {}, selectedContext) : Promise.resolve(null),
    ]);
    assertContext(selectedContext);
    if (messageHistory) {
      state.messages = messageHistory.messages;
      state.historyCoverage = { loaded: messageHistory.loaded, total: messageHistory.total, complete: messageHistory.complete };
    }
    if (analyses) {
      const latest = Array.isArray(analyses.analyses) ? analyses.analyses[0] || null : analyses.analysis || null;
      if (latest && String(latest.id || '') !== String(state.analysisMeta?.id || '')) {
        state.analysisMeta = latest;
        state.analysis = latest.result || null;
        seedDraftFromAnalysis();
      }
      if (latest) state.analysisRefreshPending.delete(conversationId);
    }
  }
  async function refreshCollectionSummary(options = {}) {
    if (!collectionReady('backgroundCollection')) return collectionBlockedResult();
    if (!state.backgroundActive || isGroupMonitorAccount()) return;
    if (state.loading || state.collectionRefreshing) { state.collectionRefreshQueued = true; return; }
    const backgroundRefresh = options?.background === true;
    // Collection refresh is account-scoped. Selecting another conversation
    // must not strand the global refresh lock or cancel list/run updates.
    const context = captureContext('');
    let selectedConversationId = String(state.currentConversationId || '');
    const beforeRenderSignature = collectionRenderSignature();
    const previousConversationSignature = currentConversationRefreshSignature();
    const previousQueueSignature = aiQueueSignature();
    const inventorySequence = loadSequence;
    state.collectionRefreshing = true;
    try {
      const [result, run, alerts, aiQueue] = await Promise.all([
        loadConversationDeltaPages(context),
        api('/api/ws/collection-runs', {}, context),
        api('/api/ws/followup-alerts?limit=8', {}, context),
        api('/api/ws/ai-jobs?limit=20', {}, context).catch(() => null),
      ]);
      assertContext(context);
      if (state.customerQaWorkspace && inventorySequence !== loadSequence) {
        state.collectionRefreshQueued = true;
        return;
      }
      applyConversationInventory(result, context.accountId);
      mergeDiscoveredGroupRows(result.groupConversations);
      selectedConversationId = reconcilePersonalConversationSelection();
      state.collectionRun = run.run || null;
      state.followupAlerts = alerts.alerts || [];
      if (aiQueue?.stats) state.aiQueueStats = aiQueue.stats;
      let listSyncResult = { synced: 0, analyzed: 0 };
      if (collectionReady('automaticHistory') && (!state.collectionRun || !['paused', 'stopped', 'completed'].includes(state.collectionRun.status))) {
         const visible = await wsBridge('discover-conversations', context).catch(error => {
          if (contextCurrent(context)) {
            const message = String(error?.message || '页面暂不可读');
            const warmupCollectorError = /后台采集视图(?:尚未就绪|仍在加载)/.test(message);
            if (warmupCollectorError && state.backgroundActive && state.wsStatus === '已连接') {
              // Collector startup/reconnect is an expected transient while the
              // hidden profile is warming up. Keep the foreground chat usable
              // and let the next polling cycle retry without a red error banner.
              if (/WS 会话列表读取失败|后台采集视图尚未就绪/.test(String(state.error || ''))) state.error = '';
            } else {
              state.error = `WS 会话列表读取失败：${message.slice(0, 240)}`;
            }
          }
           return null;
         });
        assertContext(context);
        if (visible?.supported) {
          if (/WS 会话列表读取失败|后台采集视图尚未就绪/.test(String(state.error || ''))) state.error = '';
          const visibleRows = (visible.conversations || []).map(normalizeListItem);
          mergeDiscoveredGroupRows(discoveryGroupRows(visible));
          const visibleConversations = visibleRows.filter(isAutomaticCollectibleConversation);
          const fingerprint = visibleConversationFingerprint(visibleConversations);
          if (fingerprint !== state.visibleConversationFingerprint) {
            if (visibleConversations.length) await enqueueDiscoveredConversations(visibleConversations, false, context);
            state.visibleConversationFingerprint = fingerprint;
          }
          listSyncResult = await syncConversationListPreviews(visibleConversations, context);
          if (listSyncResult.synced) {
            const refreshedAlerts = await api('/api/ws/followup-alerts?limit=8', {}, context);
            assertContext(context);
            state.followupAlerts = refreshedAlerts.alerts || [];
          }
          maybeStartAutomaticReadHistoryCollection(context);
        }
      }
      assertContext(context);
      await refreshSelectedConversationState(context, selectedConversationId, previousConversationSignature, previousQueueSignature);
      assertContext(context);
      scheduleAiQueuePump({ ...context, conversationId: '' });
      // The safety poll reads one small page when the account is unchanged and
      // walks further only while rows remain newer than the saved watermark.
      // Avoid replacing the workbench DOM unless visible data actually changed.
      if ((!backgroundRefresh || !state.active) && collectionRenderSignature() !== beforeRenderSignature) renderPreservingScroll();
    } catch (error) {
      if (contextCurrent(context) && error?.message && !/过期操作/.test(error.message)) {
        state.error = error.message;
        // A transient collector/API error must not rebuild the visible WS
        // shell while the operator is chatting. Keep the error in state so a
        // later route refresh can show it without stealing the WebView.
        if (!backgroundRefresh || !state.active) renderPreservingScroll();
        else updateStatusDom();
      }
    } finally {
      if (contextCurrent(context)) {
        state.collectionRefreshing = false;
        if (state.collectionRefreshQueued && state.backgroundActive && !state.loading) {
          state.collectionRefreshQueued = false;
          queueMicrotask(() => { void refreshCollectionSummary({ background: backgroundRefresh }); });
        }
      }
    }
  }
  function requestAccountPipelineRefresh(accountId = '') {
    const targetId = text(accountId) || String(state.activeAccountId || 'default');
    if (!state.backgroundActive) return Promise.resolve({ skipped: true });
    const account = state.accounts.find(item => String(item.id) === targetId);
    if (monitorWorkspace) {
      return account && targetId === String(state.activeAccountId)
        ? loadGroupMonitor({ background: true, silent: true })
        : Promise.resolve({ skipped: true });
    }
    if (!account) {
      // Dedicated monitor events can make the current ordinary chat eligible
      // through the shared CRM relationship, without switching its account.
      scheduleEnabledAiAccounts();
      const current = activeConversation();
      if (state.active && current && isAutomaticDirectConversation(current) && state.analysisEligibility?.eligible !== true) {
        const context = captureContext(current.id);
        return analysisEligibility(current, context, manualAnalysisCoverage(current)).then(eligibility => {
          if (!contextCurrent(context) || JSON.stringify(state.analysisEligibility) === JSON.stringify(eligibility)) return;
          state.analysisEligibility = eligibility;
          renderPreservingScroll();
        }).catch(() => null);
      }
      return Promise.resolve({ queued: true });
    }
    const queued = scheduleAiQueuePump({ accountId: targetId });
    if (targetId === String(state.activeAccountId) && collectionReady('backgroundCollection', targetId)) return refreshCollectionSummary({ background: true });
    return queued;
  }
  function collectionRenderSignature() {
    const conversations = state.conversations || [];
    const start = Math.max(0, Math.min(Number(state.conversationWindowStart) || 0, Math.max(0, conversations.length - 1)));
    const visibleRows = conversations.slice(start, start + CONVERSATION_RENDER_BATCH);
    const selected = conversations.find(row => String(row.id) === String(state.currentConversationId || ''));
    // Only the rendered window participates in the paint signature. Total,
    // newest and selected rows preserve correctness without mapping all 50k
    // conversations on every 12-second safety poll.
    const rowSignature = row => {
      const data = row.data || {};
      return [row.id, row.updatedAt || row.updated_at, row.unreadCount, String(row.lastMessageText || '').slice(0, 120), row.collectionStatus, data.historyLoaded === true ? 1 : 0, data.historyStale === true ? 1 : 0, Number(data.historyMessageCount || 0), Number(data.directionCaptureVersion || 0), Number(data.directionVersion || 0), text(data.historyFingerprint), text(data.lastMessageFingerprint)].join('\u0001');
    };
    const list = [conversations.length, start, rowSignature(conversations[0] || {}), rowSignature(selected || {}), visibleRows.map(rowSignature).join('\u0002')].join('\u0003');
    const run = state.collectionRun ? [state.collectionRun.id, state.collectionRun.status, state.collectionRun.total, state.collectionRun.discovered, state.collectionRun.collecting, state.collectionRun.completed, state.collectionRun.analyzed, state.collectionRun.skipped, state.collectionRun.failed, state.collectionRun.retryable, state.collectionRun.updatedAt || state.collectionRun.updated_at].join('\u0001') : '';
    const alerts = (state.followupAlerts || []).map(row => [row.id, row.status, row.nextFollow, row.updatedAt || row.updated_at].join('\u0001')).join('\u0002');
    const queue = aiQueueSignature();
    const lastMessage = state.messages.at(-1);
    const messages = [state.currentConversationId, state.messages.length, lastMessage?.id, lastMessage?.updatedAt || lastMessage?.updated_at, state.historyCoverage.loaded, state.historyCoverage.total, state.historyCoverage.complete ? 1 : 0].join('\u0001');
    const analysis = [state.analysisMeta?.id, state.analysisMeta?.updatedAt || state.analysisMeta?.updated_at || state.analysisMeta?.createdAt, state.analysisRefreshPending.has(String(state.currentConversationId || '')) ? 1 : 0].join('\u0001');
    return `${list}|${run}|${alerts}|${queue}|${messages}|${analysis}|${state.error || ''}|${state.aiBackgroundError || ''}`;
  }
  function autoAnalysisAccount(accountId) {
    return state.accounts.find(account => String(account.id) === String(accountId) && account.purpose !== 'group-monitor');
  }
  function scheduleEnabledAiAccounts() {
    for (const account of state.accounts) if (account.settings?.autoAnalysisEnabled === true) scheduleAiQueuePump({ accountId: String(account.id) });
  }
  function scheduleAiQueuePump(context = captureContext(''), options = {}) {
    if (!AUTOMATIC_ANALYSIS_ENABLED) return Promise.resolve({ skipped: true, code: 'AI_AUTOMATION_FROZEN' });
    const account = autoAnalysisAccount(context.accountId);
    if (!state.backgroundActive || !account || (options.explicit !== true && account.settings?.autoAnalysisEnabled !== true)) return Promise.resolve({ skipped: true });
    if (options.explicit === true) aiCandidateCursors.delete(context.accountId);
    pendingAiAccounts.add(context.accountId);
    if (aiPumpPromise || state.aiBusy) return aiPumpPromise || Promise.resolve({ queued: true });
    const controller = new AbortController();
    aiPumpController = controller;
    const generation = backgroundGeneration;
    aiPumpPromise = Promise.resolve().then(async () => {
      while (pendingAiAccounts.size && !controller.signal.aborted && !state.aiBusy) {
        const accountId = pendingAiAccounts.values().next().value;
        pendingAiAccounts.delete(accountId);
        const pumpContext = { accountId, conversationId: '', generation, backgroundAi: true, signal: controller.signal };
        if (!contextCurrent(pumpContext)) continue;
        try {
          const result = await resumeQueuedAiJobs(pumpContext, { signal: controller.signal });
          if (!contextCurrent(pumpContext)) continue;
          if (String(state.activeAccountId) === accountId) {
            state.aiBackgroundError = '';
            updateAiBackgroundErrorDom();
          }
          if (result.succeeded) {
            await getHost()?.refreshState?.();
            if (String(state.activeAccountId) === accountId && contextCurrent(pumpContext) && !isGroupMonitorAccount()) void refreshCollectionSummary({ background: true });
          }
        } catch (error) {
          if (isAiCancellation(error, controller.signal)) break;
          if (String(state.activeAccountId) === accountId && contextCurrent(pumpContext)) {
            state.aiBackgroundError = '后台 AI 分析待重试：' + String(error?.message || 'AI 服务暂不可用').replace(/[\r\n\t]+/g, ' ').slice(0, 240);
            updateAiBackgroundErrorDom();
          }
        }
      }
    }).finally(() => {
      if (aiPumpController === controller) aiPumpController = null;
      aiPumpPromise = null;
    });
    return aiPumpPromise;
  }
  async function resumeQueuedAiJobs(context, options = {}) {
    const signal = options.signal;
    throwIfAiCancelled(signal);
    const configured = await window.zhikeAI?.status?.().catch(() => null);
    if (!configured?.configured) return { succeeded: 0 };
    const settings = await api('/api/ws/settings', {}, context);
    // Explicit retry uses the same account consent as scheduled analysis.
    if (settings.autoAnalysisEnabled !== true || settings.aiEnabled === false) return { succeeded: 0 };
    await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({ action: 'recover-expired' }) }, context);
    const page = await api('/api/ws/analysis-candidates?after=' + encodeURIComponent(aiCandidateCursors.get(context.accountId) || ''), {}, context);
    throwIfAiCancelled(signal);
    assertContext(context);
    if (page.next) aiCandidateCursors.set(context.accountId, page.next);
    else aiCandidateCursors.delete(context.accountId);
    let succeeded = 0;
    let failure = '';
    for (const candidate of page.candidates || []) {
      throwIfAiCancelled(signal);
      const result = await analyzeStoredConversation(candidate.conversation, context, { signal });
      if (result.cancelled) throw aiCancellationError();
      if (result.ok) succeeded += 1;
      else if (!result.pending && !result.disabled) failure ||= result.reason || 'AI 分析失败。';
    }
    if (failure) throw new Error(failure);
    return { succeeded };
  }
  async function enqueueDiscoveredConversations(items, announce = true, context = captureContext()) {
    const directItems = (Array.isArray(items) ? items : [])
      .map(normalizeListItem)
      .filter(isAutomaticCollectibleConversation);
    if (!directItems.length) return 0;
    assertContext(context);
    if (!state.collectionRun) {
      const runResult = await api('/api/ws/collection-runs', { method: 'POST', body: JSON.stringify({}) }, context);
      assertContext(context);
      state.collectionRun = runResult.run;
    }
    const legacyByExternalId = new Map((state.conversations || []).map(row => [String(row.externalId || ''), row]));
    let queued = 0;
    const enqueueOne = async item => {
      const normalized = normalizeListItem(item);
      if (!isAutomaticCollectibleConversation(normalized)) return 0;
      const legacy = legacyByExternalId.get(`list-item-${normalized.index}`) || legacyByExternalId.get(`visible-${normalized.index}`);
      const externalId = text(normalized.externalId || legacy?.externalId || `visible-${normalized.index}`);
      const title = text(normalized.title || externalId);
      const preview = listPreviewText(normalized);
      const knownCount = Number.isSafeInteger(item.unreadCount) && item.unreadCount >= 0 && item.uncertainUnread !== true &&
        (item.unreadCount > 0 || (item.unread !== true && (item.unread === false || item.unreadStateKnown === true)));
      assertContext(context);
      const conversation = await api('/api/ws/conversations', { method: 'POST', body: JSON.stringify({
        externalId, title, conversationType: 'direct',
        lastMessageText: preview,
        ...(knownCount ? { unreadCount:item.unreadCount } : {}),
        data: { discovery: 'visible-page', ordinaryReadKnown:knownCount, conversationType: 'direct', previewOnly: true, historyLoaded: false },
      }) }, context);
      assertContext(context);
      await api('/api/ws/collection-items', { method: 'POST', body: JSON.stringify({ runId: state.collectionRun.id, conversationId: conversation.id, status: 'queued' }) }, context);
      assertContext(context);
      return 1;
    };
    for (let offset = 0; offset < directItems.length; offset += 8) {
      const chunk = directItems.slice(offset, offset + 8);
      const results = await Promise.all(chunk.map(enqueueOne));
      queued += results.reduce((sum, value) => sum + value, 0);
    }
    assertContext(context);
    const refreshed = await loadConversationDeltaPages(context);
    assertContext(context);
    applyConversationInventory(refreshed, context.accountId);
    reconcilePersonalConversationSelection();
    if (announce) toast(`已发现 ${directItems.length} 个可采集会话，入队 ${queued} 个`);
    return queued;
  }
  function splitListPreview(value) {
    const normalized = text(value).replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim();
    const withoutUnread = normalized.replace(/^\d+\s*条未读消息\s*/, '').trim();
    const stripSystemNotice = input => text(input)
      .replace(/\s*此聊天中的新消息将在发送(?:7|90)天后自动消失(?:（除非消息已保留）)?。?\s*$/g, '')
      .replace(/\s*\d+\s*条未读消息\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cleanRow = stripSystemNotice(withoutUnread);
    const marker = cleanRow.search(/\s+(?:(?:凌晨|早上|上午|中午|下午|晚上)\s*\d{1,2}:\d{2}|星期[一二三四五六日天]|昨天|今天|前天|\d{4}年\d{1,2}月\d{1,2}日)\s+/);
    if (marker < 0) return { title: cleanRow, preview: '' };
    const title = cleanRow.slice(0, marker).trim();
    const preview = stripSystemNotice(cleanRow.slice(marker).replace(/^\s+(?:(?:凌晨|早上|上午|中午|下午|晚上)\s*\d{1,2}:\d{2}|星期[一二三四五六日天]|昨天|今天|前天|\d{4}年\d{1,2}月\d{1,2}日)\s+/, ''));
    return { title, preview };
  }
  function normalizeListItem(item) {
    const declaredTitle = text(item?.title);
    const listText = text(item?.listText).replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim();
    const parts = splitListPreview(listText || declaredTitle || item?.preview || '');
    const cleanText = value => text(value)
      .replace(/\s*此聊天中的新消息将在发送(?:7|90)天后自动消失(?:（除非消息已保留）)?。?\s*$/g, '')
      .replace(/\s*\d+\s*条未读消息\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const explicitPreview = cleanText(item?.previewText);
    const itemPreview = cleanText(item?.preview);
    let title = cleanText(declaredTitle || parts.title);
    let preview = parts.preview || (explicitPreview && explicitPreview !== title ? explicitPreview : '') || (itemPreview && itemPreview !== title ? itemPreview : '');
    if (preview && title.toLocaleLowerCase().endsWith(preview.toLocaleLowerCase()) && title.length > preview.length) title = title.slice(0, -preview.length).trim();
    // WhatsApp's row-level accessibility text sometimes omits the date marker
    // from listText, while title and preview are still available separately.
    // Prefer the declared title and strip it from the combined row text.
    if (!preview && listText && title && listText !== title) {
      const lowerListText = listText.toLocaleLowerCase();
      const lowerTitle = title.toLocaleLowerCase();
      const stripped = lowerListText.startsWith(lowerTitle) ? listText.slice(title.length).trim() : '';
      if (stripped && stripped !== title) preview = cleanText(stripped);
    }
    const previewText = cleanText(preview);
    return { ...item, title: cleanText(title || listText), previewText, preview: previewText };
  }
  function listPreviewText(item, fallbackTitle = '') {
    const normalized = normalizeListItem(item);
    const title = text(normalized?.title);
    const explicit = text(normalized?.previewText);
    const listText = text(normalized?.listText);
    const fallback = text(normalized?.preview).replace(title, '').trim();
    const knownTitle = text(fallbackTitle);
    let fromKnownTitle = '';
    if (listText && knownTitle && listText.toLocaleLowerCase().startsWith(knownTitle.toLocaleLowerCase())) {
      fromKnownTitle = listText.slice(knownTitle.length).trim();
    }
    if (!fromKnownTitle && knownTitle && title && title.toLocaleLowerCase().startsWith(knownTitle.toLocaleLowerCase()) && title.length > knownTitle.length) {
      fromKnownTitle = title.slice(knownTitle.length).trim();
    }
    const fromDeclaredTitle = listText && title && listText.toLocaleLowerCase().startsWith(title.toLocaleLowerCase()) ? listText.slice(title.length).trim() : '';
    return (explicit || fallback || fromKnownTitle || fromDeclaredTitle || (title !== listText ? listText.replace(title, '').trim() : '')).slice(0, 4000);
  }
  function listPreviewFingerprint(item, preview) {
    return stableHash(JSON.stringify([text(item?.externalId), preview, text(item?.lastMessageAt), text(item?.previewDirection || 'receive')]));
  }
  async function syncAnalysisToCrm(conversation, analysisMeta, context) {
    const visible = () => !context.backgroundAi && contextCurrent(context);
    try {
      const host = getHost();
      await host?.flushStateWrites?.();
      assertContext(context);
      throwIfAiCancelled(context.signal);
      const result = await api('/api/ws/crm-sync', { method: 'POST', timeout: 30000, body: JSON.stringify({ conversationId: conversation.id, analysisId: analysisMeta.id, reviewed: true }) }, context);
      assertContext(context);
      if (visible()) {
        const conflictCount = Array.isArray(result.conflicts) ? result.conflicts.length : 0;
        state.crmSyncStatus = result.skipped ? result.reason || '分析结果已保存'
          : conflictCount ? '已补充空白字段，保留 ' + conflictCount + ' 项冲突供审核'
          : result.task ? '已更新客户档案和跟进提醒' : '已更新客户档案';
        await host?.refreshState?.().catch(() => null);
        const alerts = await api('/api/ws/followup-alerts?limit=8', {}, context).catch(() => null);
        if (alerts && visible()) state.followupAlerts = alerts.alerts || state.followupAlerts;
      }
      if (!result.skipped) window.dispatchEvent(new CustomEvent('zhike:followups-changed', { detail: { customerId: result.customer?.id || '', taskId: result.task?.id || '' } }));
      return result;
    } catch (error) {
      if (isAiCancellation(error, context.signal)) throw error;
      if (visible()) state.crmSyncStatus = '同步等待重试：' + error.message;
      return { ok: false, reason: error.message };
    }
  }
  function aiJobIdempotencyKey(conversation, transcript) {
    return 'ws:' + conversation.id + ':' + stableHash(JSON.stringify([transcript.promptVersion || core.WS_ANALYSIS_PROMPT_VERSION, transcript.customerId, transcript.sourceFingerprint, transcript.text]));
  }
  function transcriptDirectionVersion(conversation, sourceFingerprint = '') {
    const version = Number(conversation?.data?.directionVersion || 0);
    return text(sourceFingerprint) && Number.isFinite(version) && version >= 4 ? version : 0;
  }
  async function beginAiJob(conversation, transcript, context, feature = 'ws-analysis') {
    const idempotencyKey = aiJobIdempotencyKey(conversation, transcript);
    const queued = await api('/api/ws/ai-jobs', {
      method: 'POST',
      body: JSON.stringify({
        conversationId: conversation.id,
        idempotencyKey,
        maxAttempts: core.WS_ANALYSIS_LIMITS.queueAttempts,
        payload: {
          feature, promptVersion: transcript.promptVersion || core.WS_ANALYSIS_PROMPT_VERSION,
          includedMessages: transcript.included,
          totalMessages: transcript.total,
          historyComplete: transcript.historyComplete === true,
          ...(transcript.coverage ? { coverage: transcript.coverage } : {}),
          truncated: transcript.truncated,
          fingerprint: stableHash(transcript.text),
          sourceFingerprint: text(transcript.sourceFingerprint),
          customerId: transcript.customerId,
        },
      }),
    }, context);
    assertContext(context);
    state.aiQueueStats = queued.stats || state.aiQueueStats;
    const existing = queued.job;
    if (existing?.status === 'completed' && existing.analysisId) {
      const rows = await api(`/api/ws/analyses?conversationId=${encodeURIComponent(conversation.id)}&limit=50${reviewScopeQuery(transcript.coverage)}`, {}, context);
      const saved = (rows.analyses || []).find(item => String(item.id) === String(existing.analysisId));
      if (saved) return { job: existing, completed: true, analysis: saved };
    }
    const claimed = await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({ action: 'claim', jobId: existing.id }) }, context);
    assertContext(context);
    state.aiQueueStats = claimed.stats || state.aiQueueStats;
    if (!claimed.claimed) return { job: claimed.job, pending: true };
    return { job: claimed.job, pending: false };
  }
  async function failAiJob(job, context, reason) {
    if (!job?.id) return;
    try {
      const result = await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({ action: 'fail', jobId: job.id, leaseToken: job.leaseToken, error: String(reason || 'AI 分析失败').slice(0, 1000), retryable: true }) }, context);
      if (contextCurrent(context)) state.aiQueueStats = result.stats || state.aiQueueStats;
      return true;
    } catch (error) {
      // Do not leave a claimed job looking healthy when the failure write
      // itself was rejected. The durable queue will recover the lease, while
      // the visible WS panel exposes an actionable retry state without a full
      // shell redraw or a swallowed exception.
      if (contextCurrent(context)) {
        state.aiBackgroundError = `后台 AI 队列回写失败：${String(error?.message || '任务状态暂时无法保存').replace(/[\r\n\t]+/g, ' ').slice(0, 240)}`;
        updateAiBackgroundErrorDom();
      }
      return false;
    }
  }
  async function finishCrmSync(job, analysis, context) {
    await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({
      action: 'sync-complete', jobId: job.id, analysisId: analysis.id,
    }) }, context);
  }
  const visibleAnalysisCoverage = 'visible-authorized-content';
  function reviewScopeQuery(coverage) {
    return coverage === visibleAnalysisCoverage ? '&coverage=visible-authorized-content' : '';
  }
  function manualAnalysisCoverage(conversation) {
    return isAutomaticDirectConversation(conversation) && (state.customerQaWorkspace || !fullHistorySourceFingerprint(conversation)) ? visibleAnalysisCoverage : '';
  }
  async function loadAuthorizedVisibleTranscript(conversation, context, eligibility) {
    const path = '/api/ws/analysis-transcript?conversationId=' + encodeURIComponent(conversation.id)
      + reviewScopeQuery(visibleAnalysisCoverage) + '&sourceFingerprint=' + encodeURIComponent(eligibility.sourceFingerprint);
    const result = await api(path, {}, context);
    assertContext(context);
    const rows = result?.messages;
    const directionVersion = Number(result?.directionVersion || eligibility.directionVersion);
    if (result?.coverage !== visibleAnalysisCoverage || result.sourceFingerprint !== eligibility.sourceFingerprint
        || !Array.isArray(rows) || !rows.length || rows.length !== result.total || !Number.isSafeInteger(directionVersion)
        || directionVersion < 4 || rows.some(row => row.accountId !== context.accountId || row.conversationId !== conversation.id))
      throw new Error('已采集私聊的证据发生变化，请刷新后再分析。');
    return { messages: rows, loaded: rows.length, total: rows.length, directionVersion };
  }
  async function analysisEligibility(conversation, context, coverage = '') {
    const result = await api('/api/ws/analysis-eligibility?conversationId=' + encodeURIComponent(conversation.id) + reviewScopeQuery(coverage), {}, context);
    assertContext(context);
    return result;
  }
  async function assertAnalysisScope(conversation, context, transcript) {
    const eligibility = await analysisEligibility(conversation, context, transcript.coverage);
    if (!eligibility.eligible || eligibility.customerId !== transcript.customerId || eligibility.sourceFingerprint !== transcript.sourceFingerprint) {
      throw new Error(eligibility.reason || '聊天或客户关联已更新，请重新分析。');
    }
    if (context.backgroundAi) {
      const settings = await api('/api/ws/settings', {}, context);
      if (settings.autoAnalysisEnabled !== true || settings.aiEnabled === false) throw aiCancellationError('已关闭此账号的自动分析。');
    } else if (!state.aiEnabled) throw aiCancellationError('当前会话的 AI 分析已关闭。');
    throwIfAiCancelled(context.signal);
    assertContext(context);
  }
  async function analyzeStoredConversation(conversation, context, options = {}) {
    const signal = options.signal;
    let aiJob;
    let analysisSaved = false;
    try {
      throwIfAiCancelled(signal);
      if (!isAutomaticDirectConversation(conversation)) return { ok: false, pending: true, reason: '请先确认一对一聊天。' };
      const coverage = options.coverage === visibleAnalysisCoverage && !context.backgroundAi ? visibleAnalysisCoverage : '';
      const eligibility = await analysisEligibility(conversation, context, coverage);
      if (!eligibility.eligible) return { ok: false, pending: true, identityPending: eligibility.code === 'WS_CUSTOMER_LINK_PENDING', reason: eligibility.reason };
      const sourceFingerprint = coverage ? eligibility.sourceFingerprint : fullHistorySourceFingerprint(conversation);
      if (!sourceFingerprint || sourceFingerprint !== eligibility.sourceFingerprint) return { ok: false, pending: true, reason: '聊天已更新，等待刷新后再分析。' };
      const localOnly = state.customerQaWorkspace === true;
      if (localOnly && !coverage) return { ok: false, pending: true, reason: '请先手动采集当前私聊。' };
      if (!localOnly) {
        const service = await window.zhikeAI?.status?.().catch(() => null);
        if (!service?.configured || !window.zhikeAI?.request) return { ok: false, disabled: true, reason: '请先在 GPT 运营助手中配置 AI 服务。' };
      }
      const history = coverage ? await loadAuthorizedVisibleTranscript(conversation, context, eligibility)
        : await loadAllConversationMessages(conversation.id, context, conversation);
      if (!coverage && !history.complete) return { ok: false, pending: true, reason: '聊天历史尚未完整读取，已保留原文。' };
      const localAnalysis = localOnly ? core.explicitDirectProfileAnalysis(history.messages) : null;
      if (localOnly && !localAnalysis) return { ok: false, pending: true, emptyFacts: true, reason: '本次采集没有可核实的客户职业、年龄或投资年限自述。' };
      const chunks = localOnly ? [] : core.splitHistoryTranscript(history.messages, { maxChars: 16000 });
      if (!localOnly && !chunks.length) return { ok: false, pending: true, reason: '聊天暂无可分析的文字。' };
      const analysisChunks = chunks.map(chunk => ({
        ...chunk, prompt: core.buildNaturalChatAnalysisPrompt(chunk.text, { conversationId: conversation.id }),
      }));
      const budget = localOnly ? null : core.wsAnalysisBudget(analysisChunks.map(chunk => chunk.prompt), { reserveSynthesis: chunks.length > 1 });
      if (budget && !budget.tokensAllowed) return { ok: false, reason: '这段聊天超出单次分析任务的分段或 Token 预算。已保留本机记录。' };
      const transcript = {
        text: chunks.map(item => item.text).join('\n'), included: history.loaded, total: history.total,
        ...(coverage ? { coverage } : {}), historyComplete: !coverage, historyLoaded: history.loaded, historyTotal: history.total, truncated: false,
        customerId: eligibility.customerId, sourceFingerprint, chunkCount: chunks.length,
        promptVersion: localAnalysis?.extractionMethod || core.WS_ANALYSIS_PROMPT_VERSION,
        ...(budget && { budget: { estimatedInputTokens: budget.estimatedInputTokens, reservedOutputTokens: budget.reservedOutputTokens } }),
        directionVersion: coverage ? history.directionVersion : transcriptDirectionVersion(conversation, sourceFingerprint),
      };
      throwIfAiCancelled(signal);
      await assertAnalysisScope(conversation, context, transcript);
      if (!context.backgroundAi) {
        await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({ action: 'recover-expired' }) }, context);
        throwIfAiCancelled(signal);
        assertContext(context);
      }
      const feature = localOnly ? 'ws-visible-local-facts' : coverage ? 'ws-visible-analysis' : 'ws-full-history-analysis';
      aiJob = await beginAiJob(conversation, transcript, context, feature);
      if (aiJob.pending) return { ok: false, pending: true, reason: '该分析任务已入队。' };
      let saved = aiJob.analysis;
      let analysis = saved?.result;
      if (!saved) {
        analysis = localAnalysis || await analyzeHistoryChunks(analysisChunks, conversation, context, aiJob.job, { signal, transcript });
        await assertAnalysisScope(conversation, context, transcript);
        analysis.transcriptInfo = { ...transcript, text: undefined, analyzedChunks: chunks.length };
        saved = await api('/api/ws/analyses', { method: 'POST', body: JSON.stringify({
          conversationId: conversation.id, jobId: aiJob.job.id, leaseToken: aiJob.job.leaseToken,
          result: analysis, confidence: analysis.confidence, providerName: analysis.providerName, model: analysis.model,
        }) }, context);
      }
      analysisSaved = true;
      await assertAnalysisScope(conversation, context, transcript);
      const active = !context.backgroundAi || String(state.activeAccountId) === context.accountId;
      if (active && String(state.activeAccountId) === context.accountId && contextCurrent(context)) state.analysisRefreshPending.add(String(conversation.id));
      return { ok: true, analysis: saved.result || analysis, analysisMeta: saved };
    } catch (error) {
      const cancelled = isAiCancellation(error, signal);
      if (aiJob?.job?.leaseToken && !analysisSaved) await failAiJob(aiJob.job, context, cancelled ? 'AI 分析已取消，任务保留待重试。' : error.message);
      return { ok: false, cancelled, reason: String(error?.message || '分析失败。').replace(/[\r\n\t]+/g, ' ').slice(0, 300) };
    }
  }
  async function analyzeHistoryChunks(chunks, conversation, context, job, options = {}) {
    const signal = options.signal;
    const checkpoint = job?.payload?.checkpoint;
    const resumeAt = checkpoint?.chunkCount === chunks.length ? Math.min(chunks.length, Number(checkpoint.completedChunks) || 0) : 0;
    const analyses = resumeAt && checkpoint?.result ? [checkpoint.result] : [];
    for (const chunk of chunks.slice(analyses.length ? resumeAt : 0)) {
      throwIfAiCancelled(signal);
      await assertAnalysisScope(conversation, context, options.transcript);
      if (!context.backgroundAi) state.crmSyncStatus = '正在分析聊天 ' + chunk.chunkNumber + '/' + chunk.chunkCount + ' 段';
      const result = await window.zhikeAI.request({ assistantMode: 'operations', analysisDepth: 'standard',
        input: chunk.prompt,
        context: { feature: 'ws-history-segment', accountId: context.accountId, conversationId: conversation.id, chunkNumber: chunk.chunkNumber, chunkCount: chunk.chunkCount, startMessage: chunk.startIndex + 1, endMessage: chunk.endIndex + 1 },
      }, { signal });
      throwIfAiCancelled(signal);
      await assertAnalysisScope(conversation, context, options.transcript);
      if (!core.validateWsAnalysisOutput(result?.text || '')) throw new Error('AI 分析结果缺少必要字段或格式无效，等待重新分析。');
      const parsed = core.parseAiResult(result?.text || '');
      if (parsed.error) throw new Error(parsed.error);
      parsed.providerName = result.providerName || ''; parsed.model = result.model || '';
      analyses.push(parsed);
      await api('/api/ws/ai-jobs', { method: 'POST', body: JSON.stringify({ action: 'checkpoint', jobId: job.id, leaseToken: job.leaseToken, completedChunks: chunk.chunkNumber, chunkCount: chunks.length, result: core.mergeAiAnalyses(analyses) }) }, context);
    }
    const merged = core.mergeAiAnalyses(analyses);
    if (chunks.length === 1) return merged;
    await assertAnalysisScope(conversation, context, options.transcript);
    const synthesis = JSON.stringify({ summary: merged.summary, contact: merged.contact, profileFacts: merged.profileFacts, recentAnalysis: analyses.at(-1), instruction: '合并各段已提取证据；资金实力使用全部证据，聊天粘度和跟进意愿以最近会话为准。' });
    const synthesisPrompt = core.buildNaturalChatAnalysisPrompt(synthesis, { conversationId: conversation.id });
    if (!core.wsAnalysisBudget([synthesisPrompt]).tokensAllowed) throw new Error('汇总提示超出单次 Token 预算，原分析片段已保留。');
    const result = await window.zhikeAI.request({ assistantMode: 'operations', analysisDepth: 'standard',
      input: synthesisPrompt,
      context: { feature: 'ws-history-synthesis', accountId: context.accountId, conversationId: conversation.id, chunkCount: chunks.length },
    }, { signal });
    throwIfAiCancelled(signal);
    await assertAnalysisScope(conversation, context, options.transcript);
    if (!core.validateWsAnalysisOutput(result?.text || '')) throw new Error('AI 汇总结果格式无效，原分析片段已保留。');
    const final = core.parseAiResult(result?.text || '');
    if (final.error) throw new Error(final.error);
    return { ...core.mergeAiAnalyses([merged, final]), providerName: result.providerName || '', model: result.model || '' };
  }
  async function syncConversationListPreviews(items, context = captureContext()) {
    const directItems = (Array.isArray(items) ? items : [])
      .map(normalizeListItem)
      .filter(isAutomaticCollectibleConversation);
    if (state.listSyncBusy || !directItems.length) return { synced: 0, analyzed: 0 };
    state.listSyncBusy = true;
    let synced = 0, analyzed = 0, progressed = 0;
    try {
      const byExternal = new Map(state.conversations.map(item => [String(item.externalId || ''), item]));
      const legacyByIndex = new Map(state.conversations
        .filter(row => /^(?:list-item|visible)-\d+$/.test(String(row.externalId || '')))
        .map(row => [Number(String(row.externalId).split('-').at(-1)), row]));
      const syncOnePreview = async rawItem => {
        assertContext(context);
        const item = normalizeListItem(rawItem);
        if (!isAutomaticCollectibleConversation(item)) return { synced: 0, progressed: 0 };
        const legacy = legacyByIndex.get(Number(item?.index));
        const externalId = text(item?.externalId || legacy?.externalId || `visible-${item?.index}`);
        const conversation = byExternal.get(externalId) || legacy;
        const preview = listPreviewText(item, conversation?.lastMessageText || conversation?.title || '');
        if (!externalId || !conversation) return { synced: 0, progressed: 0 };
        // Some WhatsApp rows legitimately have no preview (for example a
        // newly created chat, a media-only row, or a system notice).  They
        // are still discovered and must not remain permanently queued.  Mark
        // them as list-only coverage so the run can reach N/N while AI waits
        // for an actual message transcript.
        const unreadConversation = item.status === 'skipped_unread' || item.unread === true || Number(item.unreadCount || 0) > 0 || /(?:unread|未读|new message|条未读消息)/i.test(text(item.unreadMarker));
        if (!preview) {
          if (state.collectionRun?.id) {
            const checkpoint = `list-only-${stableHash(JSON.stringify([externalId, text(item.title), text(item.lastMessageAt), Number(item.unreadCount || 0)]))}`;
            if (!preserveHistoryCollectionState(conversation) || unreadConversation) {
              await api('/api/ws/collection-items', { method: 'PATCH', body: JSON.stringify({
                runId: state.collectionRun.id,
                conversationId: conversation.id,
                status: unreadConversation ? 'skipped_unread' : 'completed',
                coverageStatus: unreadConversation ? 'unread-skipped' : 'list-only',
                checkpoint,
                lastError: unreadConversation ? '检测到未读会话，按规则跳过；请先在 WhatsApp 中自行阅读。' : '',
              }) }, context);
            }
          }
          return { synced: 0, progressed: 1 };
        }
        const fingerprint = listPreviewFingerprint(item, preview);
        const messageExternalId = `list-preview-${fingerprint}`;
        const result = await api('/api/ws/messages/batch', { method: 'POST', timeout: 30000, body: JSON.stringify({ conversationId: conversation.id, fingerprint: `list-preview-${fingerprint}`, messages: [{ externalId: messageExternalId, direction: item.previewDirection === 'send' ? 'send' : 'receive', originalText: preview, order: Date.now(), data: { source: 'ws-list-preview', previewOnly: true, listText: text(item.listText).slice(0, 2000), lastMessageAt: text(item.lastMessageAt), fingerprint } }] }) }, context);
        assertContext(context);
        const inserted = Number(result.inserted || 0);
        const updated = Number(result.updated || 0);
        // A repeated fingerprint still means the list preview is valid. Mark
        // the collection item complete even when the message was already
        // stored (or the server reports no-op counters after a retry).
        const refreshedConversation = state.conversations.find(row => String(row.id) === String(conversation.id));
        // Keep the server's chronology. The list scan may repeat unchanged
        // previews every few seconds; stamping them with now would reorder
        // the whole sidebar and create needless rerenders.
        if (refreshedConversation && preview !== refreshedConversation.lastMessageText) refreshedConversation.lastMessageText = preview;
        const previewSignatureKey = String(conversation.id);
        const previewChanged = state.previewAnalysisSignatures.get(previewSignatureKey) !== fingerprint;
        // A repeated list refresh must not downgrade an already analyzed item
        // back to pending. Only a new preview fingerprint starts a fresh AI run.
        if (state.collectionRun?.id) {
          // List previews must never overwrite full-history/history-stale
          // coverage. Native ingest owns source fingerprint invalidation and
          // will queue a fresh capture when the real list fingerprint changes.
          if (!preserveHistoryCollectionState(conversation) || unreadConversation) {
            const itemPatch = { runId: state.collectionRun.id, conversationId: conversation.id, status: unreadConversation ? 'skipped_unread' : 'completed', coverageStatus: unreadConversation ? 'unread-skipped' : 'list-preview', checkpoint: fingerprint };
            if (unreadConversation) itemPatch.lastError = '检测到未读会话，按规则跳过；请先在 WhatsApp 中自行阅读。';
            else if (previewChanged) itemPatch.analysisStatus = 'pending';
            await api('/api/ws/collection-items', { method: 'PATCH', body: JSON.stringify(itemPatch) }, context);
            assertContext(context);
            state.previewAnalysisSignatures.set(previewSignatureKey, fingerprint);
          }
        }
        // Keep a new preview pending in the persisted collection item.  The
        // next background poll (or a restart) resumes it through the durable
        // AI queue; never retain work only in renderer memory.
        return { synced: Math.max(1, inserted + updated), progressed: 1 };
      };
      // Keep the list scan responsive while avoiding a thousand serial
      // network round trips when a WhatsApp account has a large chat list.
      const previewItems = directItems.slice(0, 5000);
      for (let offset = 0; offset < previewItems.length; offset += 8) {
        const results = await Promise.all(previewItems.slice(offset, offset + 8).map(syncOnePreview));
        synced += results.reduce((sum, value) => sum + Number(value?.synced || 0), 0);
        progressed += results.reduce((sum, value) => sum + Number(value?.progressed || 0), 0);
      }
      // AI may spend up to the provider budget on a single conversation.
      // Queue it on the independent single-lane pump so list persistence and
      // collection progress never wait for an AI network request.
      scheduleAiQueuePump({ ...context, conversationId: '' });
      if (progressed) {
        if (state.collectionRun?.id) {
          const itemsResult = await api(`/api/ws/collection-items?runId=${encodeURIComponent(state.collectionRun.id)}`, {}, context);
          const items = Array.isArray(itemsResult.items) ? itemsResult.items : [];
          const completed = items.filter(item => item.status === 'completed').length;
          const analyzedItems = items.filter(item => item.analysisStatus === 'completed').length;
          const failed = items.filter(item => item.status === 'failed').length;
          const retryable = items.filter(item => ['failed', 'retryable'].includes(item.status) || ['retryable', 'failed'].includes(item.analysisStatus)).length;
          const runResult = await api('/api/ws/collection-runs', { method: 'PATCH', body: JSON.stringify({ id: state.collectionRun.id, status: 'discovering', total: items.length, discovered: items.length, completed, analyzed: Math.max(analyzedItems, analyzed), failed, retryable, cursor: JSON.stringify({ mode: 'list-preview', synced, progressed, analyzed, syncedAt: nowIso() }), lastSuccessAt: nowIso() }) }, context);
          if (runResult?.run) state.collectionRun = runResult.run;
        }
        const refreshed = await loadConversationDeltaPages(context);
        assertContext(context);
        applyConversationInventory(refreshed, context.accountId);
        reconcilePersonalConversationSelection();
      }
      if (analyzed && getHost()?.refreshState) await getHost().refreshState().catch(() => {});
      return { synced, progressed, analyzed };
    } finally { state.listSyncBusy = false; }
  }
  async function createCollectionRun() {
    if (!collectionReady('automaticHistory')) return rejectCollectionAction(captureContext(''), 'automaticHistory');
    const context = captureContext('');
    try {
      const result = await api('/api/ws/collection-runs', { method: 'POST', body: JSON.stringify({}) }, context);
      assertContext(context);
      state.collectionRun = result.run;
      render();
      if (collectionReady('automaticHistory')) await collectAllReadConversations();
      else toast('已创建采集任务，请登录并保持 WS 连接后开始自动采集');
    } catch (error) { if (contextCurrent(context)) { state.error = error.message; render(); } }
  }
  async function collectAllReadConversations() {
    if (!collectionReady('automaticHistory')) return rejectCollectionAction(captureContext(''), 'automaticHistory');
    if (state.busy.readHistory) return;
    const context = captureContext();
    state.busy.readHistory = true;
    state.readHistoryAutoStarted = true;
    state.error = '';
    render();
    try {
      if (!state.collectionRun?.id) {
        const created = await api('/api/ws/collection-runs', { method: 'POST', body: JSON.stringify({}) }, context);
        assertContext(context);
        state.collectionRun = created.run;
      }
      const running = await api('/api/ws/collection-runs', { method: 'PATCH', body: JSON.stringify({ id: state.collectionRun.id, status: 'running' }) }, context);
      assertContext(context);
      if (running?.run) state.collectionRun = running.run;
      const result = await wsBridge('collect-all-read', context);
      assertContext(context);
      if (!result?.supported || !result.started) throw new Error(result?.error || '当前 WS 页面不支持已读会话自动采集。');
      state.readHistorySkipped = Array.isArray(result.skippedUnread) ? result.skippedUnread : [];
      toast(`已启动已读会话自动采集${state.readHistorySkipped.length ? `，当前窗口跳过未读 ${state.readHistorySkipped.length} 个` : ''}。`);
      void refreshCollectionSummary({ background: true });
    } catch (error) {
      state.readHistoryAutoStarted = false;
      if (contextCurrent(context)) { state.error = error.message || '已读会话自动采集失败。'; toast(state.error, 'x'); }
    } finally {
      if (contextCurrent(context)) { state.busy.readHistory = false; render(); }
    }
  }
  function maybeStartAutomaticReadHistoryCollection(context = captureContext()) {
    if (!collectionReady('automaticHistory', context.accountId)) return collectionBlockedResult(context.accountId, 'automaticHistory');
    if (!state.backgroundActive || !collectionReady('automaticHistory', context.accountId) || state.readHistoryAutoStarted || state.busy.readHistory) return;
    if (state.collectionRun && ['paused', 'stopped', 'completed'].includes(state.collectionRun.status)) return;
    // List discovery and preview sync always happen first. Once the page is
    // connected, start one durable read-history pass for this account. The
    // native collector re-checks unread badges immediately before opening each
    // row, so background refreshes cannot accidentally mark unread chats read.
    state.readHistoryAutoStarted = true;
    queueMicrotask(() => {
      if (!contextCurrent(context)) { state.readHistoryAutoStarted = false; return; }
      void collectAllReadConversations();
    });
  }
  async function updateCollectionRun(status, context = captureContext(''), run = state.collectionRun) {
    if (!run?.id) return;
    const runId = run.id;
    try {
      const capability = collectionCapability(context.accountId);
      if (status === 'paused' || status === 'stopped') {
        if (capability.state === 'available') {
          const paused = await wsBridge('pause-collector', context);
          assertContext(context);
          if (paused?.ok === false || paused?.error || collectionCapability(context.accountId).collectorState !== 'paused') throw new Error(paused?.error || '后台采集暂停尚未确认，任务状态未修改。');
        }
      } else if (status === 'running' || status === 'discovering') {
        if (!capability.automaticHistory) return rejectCollectionAction(context, 'automaticHistory');
        if (capability.state === 'available' && capability.collectorState === 'paused') {
          await wsBridge('resume-collector', context);
          assertContext(context);
        }
        if (!collectionReady('automaticHistory', context.accountId)) return rejectCollectionAction(context, 'automaticHistory');
      }
      const result = await api('/api/ws/collection-runs', { method: 'PATCH', body: JSON.stringify({ id: runId, status }) }, context);
      assertContext(context);
      if (context.section === 'tasks') { toast('任务状态已更新'); return; }
      state.collectionRun = result.run;
      toast(status === 'paused' ? '采集已暂停' : status === 'stopped' ? '采集已停止' : '采集已继续'); render();
      if (status === 'running') await resumeCollectionFromCheckpoint(context);
    } catch (error) { if (contextCurrent(context)) { state.error = error.message; render(); } }
  }
  async function resumeCollectionFromCheckpoint(context = captureContext()) {
    if (!collectionReady('automaticHistory', context.accountId)) return rejectCollectionAction(context, 'automaticHistory');
    if (!state.collectionRun?.id || !['running','discovering'].includes(state.collectionRun.status) || !collectionReady('automaticHistory', context.accountId)) return;
    assertContext(context);
    const visible = await wsBridge('discover-conversations', context).catch(() => null);
    assertContext(context);
    if (!visible?.supported) return;
    const visibleRows = (Array.isArray(visible.conversations) ? visible.conversations : []).map(normalizeListItem);
    mergeDiscoveredGroupRows(discoveryGroupRows(visible));
    const items = visibleRows.filter(isAutomaticCollectibleConversation);
    if (items.length) await enqueueDiscoveredConversations(items, false, context);
    const listSync = await syncConversationListPreviews(items, context);
    if (listSync.synced) state.followupAlerts = (await api('/api/ws/followup-alerts?limit=8', {}, context)).alerts || state.followupAlerts;
    const cursor = JSON.stringify({ lastExternalId: text(items.at(-1)?.externalId || ''), discovered: items.length, scannedAt: nowIso() });
    const result = await api('/api/ws/collection-runs', { method: 'PATCH', body: JSON.stringify({ id: state.collectionRun.id, status: 'discovering', discovered: Math.max(Number(state.collectionRun.discovered || 0), items.length), total: Math.max(Number(state.collectionRun.total || 0), items.length), cursor, resumeCount: Number(state.collectionRun.resumeCount || 0) + 1, lastSuccessAt: nowIso() }) }, context);
    assertContext(context);
    state.collectionRun = result.run;
    state.discoveredConversations = items;
    state.visibleConversationFingerprint = visibleConversationFingerprint(items);
    render();
    state.readHistoryAutoStarted = false;
    await collectAllReadConversations();
  }
  async function discoverConversations() {
    if (isGroupMonitorAccount() || !collectionReady()) return rejectCollectionAction();
    const context = captureContext('');
    try {
      const result = await wsBridge('discover-conversations', context);
      assertContext(context);
      if (!result?.supported || result.coverage !== 'rendered-list-only') throw new Error(result?.error || '当前页面未返回可见会话列表。');
      const visibleRows = (Array.isArray(result.conversations) ? result.conversations : []).map(normalizeListItem).filter(isAutomaticCollectibleConversation);
      await loadConversations();
      assertContext(context);
      toast(`当前渲染的列表中有 ${visibleRows.length} 个已识别私聊。`);
    }
    catch (error) { if (contextCurrent(context)) { state.error = error.message; render(); } }
  }
  function visibleIncrementalCapture() {
    const value = visibleIncrementalStates.get(String(state.activeAccountId));
    return !monitorWorkspace && state.customerQaWorkspace && !state.s5QaOffline && value?.supported === true ? value : null;
  }
  function rememberVisibleIncrementalCapture(payload) {
    const value = payload?.visibleIncrementalCapture || payload?.collectionCapability?.visibleIncrementalCapture;
    const accountId = text(payload?.accountId);
    if (!value || !accountId || monitorWorkspace || !state.customerQaWorkspace || state.s5QaOffline) return;
    if (!['idle', 'running', 'paused', 'error'].includes(value.state) || !Number.isSafeInteger(value.revision) || value.revision < 0) return;
    const previous = visibleIncrementalStates.get(accountId);
    if (previous && value.revision < previous.revision) return;
    const conversationKey = visibleDirectConversationKey(value.conversationKey);
    if (value.state === 'running' && (!conversationKey || !text(value.sessionId))) return;
    const normalized = { supported: value.supported === true, state: value.state, conversationKey, revision: value.revision, sessionId: text(value.sessionId),
      reason: text(value.reason).slice(0, 500), queued: value.queued === true, lastCommittedAt: text(value.lastCommittedAt),
      accepted: Number.isSafeInteger(value.accepted) && value.accepted >= 0 ? value.accepted : 0,
      observedCount: Number.isSafeInteger(value.observedCount) && value.observedCount >= 0 ? value.observedCount : 0,
      committedObservedCount: Number.isSafeInteger(value.committedObservedCount) && value.committedObservedCount >= 0 ? value.committedObservedCount : 0,
      maxMessages: Number.isSafeInteger(value.maxMessages) && value.maxMessages > 0 ? value.maxMessages : 1000,
      maxMessageBytes: Number.isSafeInteger(value.maxMessageBytes) && value.maxMessageBytes > 0 ? value.maxMessageBytes : 900000,
      capacityReached: value.capacityReached === true, coverage: text(value.coverage), historyComplete: false };
    visibleIncrementalStates.set(accountId, normalized);
    state.accounts = state.accounts.map(account => String(account.id) === accountId ? { ...account, visibleIncrementalCapture: normalized } : account);
    updateVisibleIncrementalControls();
  }
  function renderVisibleIncrementalControls() {
    const value = visibleIncrementalCapture();
    if (!value) return '';
    const running = value.state === 'running';
    const label = visibleIncrementalRequest ? '正在确认…' : running ? '暂停增量采集' : '开始当前私聊增量采集';
    const status = running ? (value.capacityReached ? '已达采集上限' : '正在采集当前已读私聊的可见消息') + (value.queued ? ' · 等待本机写入确认' : '') : value.reason || '仅采集当前已打开且已读的私聊可见消息';
    const observed = ` · 本次授权已观察 ${value.observedCount}/${value.maxMessages} 条`;
    const committed = value.lastCommittedAt ? ` · 最近写入 ${displayTime(value.lastCommittedAt)} · 已确认窗口 ${value.committedObservedCount} 条 · 本次新增写入 ${value.accepted} 条` : '';
    const coverage = ' · 仅本次授权已观察窗口，不代表完整历史' + (value.capacityReached ? '；继续采集需重新授权' : '');
    return `<button type="button" class="btn small" data-ws-action="${running ? 'pause-visible-incremental' : 'start-visible-incremental'}" ${visibleIncrementalRequest ? 'disabled' : ''}>${esc(label)}</button><span class="ws-muted" role="status">${esc(status + observed + committed + coverage)}</span>`;
  }
  function updateVisibleIncrementalControls() {
    if (!ownsWorkspace()) return;
    const root = document.querySelector('[data-ws-visible-incremental]');
    if (root) root.innerHTML = renderVisibleIncrementalControls();
    const manual = document.querySelector('[data-ws-action="capture-visible-messages"]');
    if (manual) manual.disabled = Boolean(state.s5QaOffline || state.busy.import || state.busy.capture || visibleCaptureRequest
      || pendingVisibleSelection?.loading || visibleIncrementalRequest || visibleIncrementalCapture()?.state === 'running');
  }
  async function pauseVisibleIncrementalCapture() {
    const value = visibleIncrementalCapture();
    if (!visibleIncrementalRequest && value?.state !== 'running') return;
    if (visibleIncrementalRequest?.kind === 'pause') return visibleIncrementalRequest.promise;
    const operation = visibleIncrementalRequest = { kind: 'pause' };
    const context = captureContext('');
    updateVisibleIncrementalControls();
    operation.promise = (async () => {
      try {
        const result = await wsBridge('pause-visible-incremental', context);
        if (visibleIncrementalRequest === operation && String(result?.accountId) === context.accountId) rememberVisibleIncrementalCapture(result);
      } catch (error) {
        if (contextCurrent(context) && ownsWorkspace()) toast('暂停确认失败：' + error.message, 'x');
      } finally {
        if (visibleIncrementalRequest === operation) visibleIncrementalRequest = null;
        updateVisibleIncrementalControls();
      }
    })();
    return operation.promise;
  }
  async function startVisibleIncrementalCapture() {
    if (!visibleIncrementalCapture() || !ownsWorkspace() || state.wsWorkspaceView !== 'chat' || visibleIncrementalRequest
        || visibleCaptureRequest || pendingVisibleSelection || state.busy.capture || state.busy.import) return;
    const context = captureContext('');
    const operation = visibleIncrementalRequest = { kind: 'start' };
    const current = () => visibleIncrementalRequest === operation && contextCurrent(context)
      && visibleIncrementalCapture() && ownsWorkspace() && state.wsWorkspaceView === 'chat';
    updateVisibleIncrementalControls();
    try {
      const identity = await wsBridge('identify-visible-direct', context);
      if (!current()) return;
      const expectedConversationKey = visibleDirectConversationKey(identity?.conversationKey);
      if (identity?.supported !== true || String(identity.accountId) !== context.accountId || !expectedConversationKey)
        throw new Error(identity?.error || '请先打开并阅读当前一对一私聊。');
      const selected = activeConversation();
      if (state.conversationSelectionManual && (!isAutomaticDirectConversation(selected)
          || visibleDirectConversationKey(selected.externalId) !== expectedConversationKey || selected.unread === true || Number(selected.unreadCount) > 0))
        throw new Error('本机所选会话与当前已读私聊不符，请重新选择。');
      const result = await wsBridge('start-visible-incremental', context, { expectedConversationKey });
      if (!current()) return;
      const capture = result?.visibleIncrementalCapture;
      if (String(result?.accountId) !== context.accountId || capture?.supported !== true || capture.state !== 'running'
          || visibleDirectConversationKey(capture.conversationKey) !== expectedConversationKey || !text(capture.sessionId)
          || !Number.isSafeInteger(capture.revision) || capture.revision < 0)
        throw new Error(result?.error || '桌面未确认当前私聊增量采集已启动。');
      rememberVisibleIncrementalCapture(result);
    } catch (error) {
      if (current()) toast(error.message || '当前私聊增量采集启动失败。', 'x');
    } finally {
      if (visibleIncrementalRequest === operation) visibleIncrementalRequest = null;
      updateVisibleIncrementalControls();
    }
  }
  function renderVisibleCaptureButton() {
    return `<button class="btn small" data-ws-action="capture-visible-messages" ${state.s5QaOffline || state.busy.import || state.busy.capture || visibleCaptureRequest || pendingVisibleSelection?.loading || visibleIncrementalRequest || visibleIncrementalCapture()?.state === 'running' ? 'disabled' : ''}>${visibleCaptureRequest ? '正在加入队列…' : state.customerQaWorkspace ? '采集已打开私聊' : '采集当前消息'}</button><span data-ws-visible-incremental>${renderVisibleIncrementalControls()}</span>`;
  }
  function visibleDirectConversationKey(value) {
    const key = text(value).toLowerCase();
    return /^[0-9]{5,25}@(c\.us|s\.whatsapp\.net|lid)$/.test(key) ? key.replace(/@c\.us$/, '@s.whatsapp.net') : '';
  }
  function visibleSelectionCurrent(selection) {
    return pendingVisibleSelection === selection && state.customerQaWorkspace && !state.s5QaOffline
      && !state.conversationSelectionManual && contextCurrent(selection.context) && ownsWorkspace() && state.wsWorkspaceView === 'chat'
      && (!selection.incrementalSessionId || (visibleIncrementalRequest?.kind !== 'pause' && visibleIncrementalCapture()?.state === 'running'
        && visibleIncrementalCapture()?.sessionId === selection.incrementalSessionId));
  }
  async function selectCommittedVisibleConversation(selection) {
    if (!visibleSelectionCurrent(selection) || selection.loading) return;
    selection.loading = true;
    try {
      const { conversations } = await api(`/api/ws/conversations?directKey=${encodeURIComponent(selection.key)}`, {}, selection.context);
      if (!visibleSelectionCurrent(selection)) return;
      const matches = (Array.isArray(conversations) ? conversations : []).filter(row => row?.id && String(row.accountId) === selection.context.accountId
        && isAutomaticDirectConversation(row) && visibleDirectConversationKey(row.externalId) === selection.key);
      if (matches.length !== 1) throw new Error('消息已写入，但本机未找到唯一匹配的私聊。');
      if (matches[0].unread === true || Number(matches[0].unreadCount) > 0)
        throw new Error('消息已写入，当前会话有未读消息。请在 WhatsApp 中阅读后再采集。');
      // A full inventory read begun before the receipt can still contain zero rows.
      ++loadSequence;
      state.conversations = mergeConversationInventory(state.conversations, matches);
      if (String(state.currentConversationId) !== String(matches[0].id)) state.messages = [];
      await loadConversationData(matches[0].id, true, selection.context);
      if (visibleSelectionCurrent(selection) && String(state.currentConversationId) === String(matches[0].id)) {
        toast(state.error ? '消息已写入，暂时无法加载当前私聊的资料。' : '可见消息已写入本机，已选中对应私聊。', state.error ? 'x' : 'check');
      }
    } catch (error) {
      if (visibleSelectionCurrent(selection)) toast(error.message || '消息已写入，暂时无法读取本机会话。', 'x');
    } finally {
      if (pendingVisibleSelection === selection) {
        const redraw = visibleSelectionCurrent(selection) && !visibleCaptureRequest;
        pendingVisibleSelection = null;
        updateVisibleIncrementalControls();
        if (redraw) renderPreservingScroll();
      }
    }
  }
  async function captureVisibleMessages() {
    if (visibleIncrementalRequest || visibleIncrementalCapture()?.state === 'running') { toast('当前私聊正在持续采集，请先暂停再手动采集。', 'x'); return; }
    if (monitorWorkspace || state.s5QaOffline || !ownsWorkspace() || state.wsWorkspaceView !== 'chat' || visibleCaptureRequest || pendingVisibleSelection?.loading || state.busy.capture || state.busy.import) return;
    const current = activeConversation();
    const identifyVisible = state.customerQaWorkspace && !state.conversationSelectionManual;
    let expectedConversationKey = isAutomaticDirectConversation(current) ? text(current.externalId) : '';
    let key = visibleDirectConversationKey(expectedConversationKey);
    if (!identifyVisible && !key) { toast('请先选择有已确认标识的一对一会话，再采集当前可见消息。', 'x'); return; }
    if (!identifyVisible && state.customerQaWorkspace && (current.unread === true || Number(current.unreadCount) > 0)) {
      toast('请先在 WhatsApp 中阅读当前私聊。', 'x'); return;
    }
    const context = captureContext(identifyVisible ? '' : current.id);
    const selection = identifyVisible ? { context, key: '', packetId: '', receipts: new Set() } : null;
    pendingVisibleSelection = selection;
    const request = visibleCaptureRequest = Symbol();
    const ownsCapture = () => !state.s5QaOffline && visibleCaptureRequest === request && contextCurrent(context)
      && ownsWorkspace() && state.wsWorkspaceView === 'chat' && (!selection || visibleSelectionCurrent(selection));
    state.error = '';
    render();
    try {
      if (selection) {
        const identity = await wsBridge('identify-visible-direct', context);
        if (!ownsCapture()) return;
        key = visibleDirectConversationKey(identity?.conversationKey);
        if (identity?.supported !== true || String(identity.accountId || '') !== context.accountId || !key)
          throw new Error(identity?.error || '请在普通 WS 打开并阅读要采集的一对一聊天。');
        selection.key = key;
        expectedConversationKey = key;
      }
      const result = await wsBridge('capture-visible-messages', context, { expectedConversationKey });
      if (!ownsCapture()) return;
      const packetId = text(result?.packetId);
      if (result?.supported !== true || result.queued !== true || String(result.accountId || '') !== context.accountId
          || visibleDirectConversationKey(result.conversationKey) !== key || !packetId || !Number.isSafeInteger(result.count) || result.count < 1)
        throw new Error(result?.error || '桌面尚未确认当前会话的可见消息已进入队列。');
      if (selection) {
        selection.packetId = packetId;
        if (selection.receipts.has(packetId)) { await selectCommittedVisibleConversation(selection); return; }
      } else {
        const receipt = visibleCaptureReceipts.get(packetId);
        if (receipt?.accountId === context.accountId && receipt.key === key) return;
      }
      toast(`已将 ${result.count} 条可见消息加入本机队列，等待写入。`);
    } catch (error) {
      if (ownsCapture()) { state.error = error.message || '当前可见消息采集失败。'; toast(state.error, 'x'); }
    } finally {
      if (selection && !selection.packetId && pendingVisibleSelection === selection) pendingVisibleSelection = null;
      if (visibleCaptureRequest === request) {
        visibleCaptureRequest = null;
        render();
      }
    }
  }
  async function refreshCommittedVisibleCapture(payload) {
    if (monitorWorkspace || payload?.captureKind !== 'direct-visible' || payload.background !== false) return;
    const accountId = text(payload.accountId);
    const packetId = text(payload.packetId);
    const key = visibleDirectConversationKey(payload.conversationKey);
    if (!accountId || accountId !== String(state.activeAccountId) || !packetId || !key || visibleCaptureReceipts.has(packetId)) return;
    const incrementalReceipt = payload.visibleIncrementalCapture;
    const watcher = visibleIncrementalCapture();
    if (incrementalReceipt) {
      if (payload.complete !== true || incrementalReceipt.supported !== true || incrementalReceipt.state !== 'running'
          || watcher?.state !== 'running' || visibleIncrementalRequest?.kind === 'pause'
          || !watcher.sessionId || incrementalReceipt.sessionId !== watcher.sessionId
          || key !== watcher.conversationKey || visibleDirectConversationKey(incrementalReceipt.conversationKey) !== key
          || !Number.isSafeInteger(incrementalReceipt.revision) || incrementalReceipt.revision < watcher.revision) return;
      rememberVisibleIncrementalCapture(payload);
    }
    visibleCaptureReceipts.set(packetId, { accountId, key });
    if (visibleCaptureReceipts.size > 64) visibleCaptureReceipts.delete(visibleCaptureReceipts.keys().next().value);
    const selection = pendingVisibleSelection;
    if (selection && visibleSelectionCurrent(selection)) {
      if (selection.key === key) {
        if (selection.packetId === packetId) await selectCommittedVisibleConversation(selection);
        else if (!selection.packetId) {
          selection.receipts.add(packetId);
          if (selection.receipts.size > 64) selection.receipts.delete(selection.receipts.values().next().value);
        }
      }
      return;
    }
    if (incrementalReceipt && !state.conversationSelectionManual && ownsWorkspace() && state.wsWorkspaceView === 'chat'
        && visibleDirectConversationKey(activeConversation()?.externalId) !== key) {
      const selection = pendingVisibleSelection = { context: captureContext(''), key, packetId, receipts: new Set(), incrementalSessionId: watcher.sessionId };
      await selectCommittedVisibleConversation(selection);
      return;
    }
    const current = activeConversation();
    if (!ownsWorkspace() || state.wsWorkspaceView !== 'chat' || !isAutomaticDirectConversation(current)
        || visibleDirectConversationKey(current.externalId) !== key) return;
    const context = captureContext(current.id);
    const sequence = ++visibleCaptureRefreshSequence;
    const ownsRefresh = () => sequence === visibleCaptureRefreshSequence && contextCurrent(context)
      && ownsWorkspace() && state.wsWorkspaceView === 'chat'
      && (!incrementalReceipt || (visibleIncrementalRequest?.kind !== 'pause' && visibleIncrementalCapture()?.state === 'running'
        && visibleIncrementalCapture()?.sessionId === watcher.sessionId));
    toast('当前可见消息已写入本机。');
    try {
      const history = await loadAllConversationMessages(context.conversationId, context);
      if (!ownsRefresh()) return;
      state.messages = history.messages;
      state.historyCoverage = { loaded: history.loaded, total: history.total, complete: false };
      renderPreservingScroll();
      if (payload.complete && payload.accepted > 0 && Array.isArray(payload.visibleMessageIds)
          && !state.s5QaOffline && !state.customerQaWorkspace && !monitorWorkspace) {
        const ids = new Set(payload.visibleMessageIds);
        for (const message of history.messages) {
          if (!ownsRefresh() || !state.settings.enabled || !state.settings.receive) break;
          if (ids.has(message.externalId) && message.direction === 'receive' && !message.translatedText
              && message.translationStatus !== 'failed' && !messageContentCleared(message)) {
            await translateMessage(message.id, context);
          }
        }
      }
    } catch (error) {
      if (ownsRefresh())
        toast('消息已写入本机，暂时无法刷新本地消息列表。', 'x');
    }
  }
  function renderFollowupAlerts(alerts = state.followupAlerts || []) {
    if (!alerts.length) return '<p class="ws-muted">当前没有自动识别出的待跟进客户。</p>';
    return `<div class="ws-followup-alerts">${alerts.map(item => {
      const confidence = Math.round(Number(item.confidence || 0) * 100);
      return `<article class="ws-followup-alert ${esc(item.priority || 'today')}">
        <div class="ws-followup-alert-head"><strong>${esc(item.title || item.externalId || '未命名客户')}</strong><span>${esc(item.reason || item.intent || '建议跟进')}</span></div>
        <p>${esc(item.objective || item.nextStep || item.summary || '请人工查看会话并确认下一步')}</p>
        ${item.opener ? `<p class="ws-followup-opener"><strong>建议开场：</strong>${esc(item.opener)}</p>` : ''}
        ${Array.isArray(item.talkingPoints) && item.talkingPoints.length ? `<p class="ws-muted">话题：${item.talkingPoints.map(esc).join(' → ')}</p>` : ''}
        ${Array.isArray(item.avoidTopics) && item.avoidTopics.length ? `<p class="ws-error-line">避免：${item.avoidTopics.map(esc).join('；')}</p>` : ''}
        <div class="ws-followup-alert-meta"><span>${item.followupTime ? `计划 ${esc(String(item.followupTime).slice(0, 16))}` : '未设置时间'}</span><span>优先级 ${Number(item.priorityScore || 0)}/100</span><span>置信度 ${confidence}%</span></div>
        <div class="ws-followup-alert-actions"><button class="btn small" data-ws-action="open-followup-alert" data-id="${esc(item.conversationId)}">查看会话</button><button class="btn small" data-ws-action="done-followup-alert" data-alert-id="${esc(item.id || '')}" data-alert-key="${esc(item.alertKey || '')}">已处理</button><button class="btn small" data-ws-action="snooze-followup-alert" data-alert-id="${esc(item.id || '')}" data-alert-key="${esc(item.alertKey || '')}">明日提醒</button><button class="btn small" data-ws-action="dismiss-followup-alert" data-alert-id="${esc(item.id || '')}" data-alert-key="${esc(item.alertKey || '')}">忽略</button></div>
      </article>`;
    }).join('')}</div>`;
  }
  async function updateFollowupAlert(element, status) {
    const context = captureContext();
    const snoozedUntil = status === 'snoozed' ? new Date(Date.now() + 86400000).toISOString() : '';
    try {
      const result = await api('/api/ws/followup-alerts', { method: 'PATCH', body: JSON.stringify({ id: text(element?.dataset?.alertId), alertKey: text(element?.dataset?.alertKey), status, snoozedUntil }) }, context);
      assertContext(context);
      const saved = result.alert;
      state.followupAlerts = state.followupAlerts.map(item => String(item.id) === String(saved.id) ? { ...item, status: saved.status, snoozedUntil: saved.snoozedUntil } : item).filter(item => !['done','dismissed'].includes(item.status));
      render();
      toast(status === 'done' ? '已标记为已处理' : status === 'snoozed' ? '已安排明日提醒' : '已忽略本条提醒');
    } catch (error) { if (contextCurrent(context)) toast(error.message, 'x'); }
  }
  function wsCollectionPipelineStages() {
    const run = state.collectionRun;
    const fullHistoryCount = state.conversations.filter(item => item.data?.historyLoaded === true && Number(item.data?.directionVersion || 0) >= 4 && Boolean(fullHistorySourceFingerprint(item))).length;
    const discovered = Math.max(0, Number(run?.discovered || 0));
    const skipped = Math.max(0, Number(run?.skipped || 0));
    const analyzed = Math.max(0, Number(run?.analyzed || 0));
    const retryable = Math.max(0, Number(run?.retryable || 0));
    const pendingHistory = Math.max(0, discovered - fullHistoryCount - skipped);
    const profileReady = Math.min(analyzed, Number(run?.completed || analyzed));
    const pipeline = [
      ['历史列表发现', discovered, '本机任务发现的会话'],
      ['完整历史', fullHistoryCount, fullHistoryCount ? '已载入且核实完整的会话' : '暂无已核实的完整历史'],
      ['AI 分析', analyzed, fullHistoryCount > analyzed ? `队列 ${fullHistoryCount - analyzed}` : '已同步'],
      ['档案与任务', profileReady, state.aiEnabled ? '本机已有结果' : 'AI 已关闭'],
    ];
    return { run, fullHistoryCount, discovered, skipped, analyzed, retryable, pendingHistory, profileReady, pipeline };
  }
  function renderWsCockpit() {
    const run = state.collectionRun;
    const status = workspaceConnectionLabel() || state.wsStatus || '等待登录';
    const background = collectorStatusLabel();
    const activeId = String(state.activeAccountId || '');
    const accounts = monitorWorkspace ? state.accounts : foregroundAccounts();
    const accountPills = accounts.length
      ? accounts.map(account => {
        const active = String(account.id) === activeId;
        const accountStatus = accountStatusLabel(account);
        return `<button class="ws-account-pill ${active ? 'active' : ''}" data-ws-action="switch-account" data-account-id="${esc(account.id)}" aria-pressed="${active ? 'true' : 'false'}"><i></i><span>${esc(accountDisplayName(account))}</span><small>${esc(accountStatus)}</small></button>`;
      }).join('')
      : '<span class="ws-cockpit-empty">暂无账号</span>';
    const collectionAction = monitorWorkspace ? renderCollectorControls() : '';
    return `<div class="ws-command-rail" aria-label="WS 账号与连接"><div class="ws-cockpit-bar">
      <div class="ws-cockpit-accounts" aria-label="WS 账号列表"><span class="ws-cockpit-label">账号</span>${accountPills}<button class="ws-account-pill add" data-ws-action="create-account" ${state.accountBusy ? 'disabled' : ''}>＋ 添加账号</button></div>
      <div class="ws-cockpit-controls" aria-label="WS 连接"><button class="ws-cockpit-action primary" data-ws-action="open" ${state.s5QaOffline || state.busy.connection ? 'disabled' : ''}>${state.wsStatus === '已连接' ? '已打开 WS' : '扫码登录'}</button><span class="ws-cockpit-status ${status === '已连接' ? 'is-online' : ''}" title="WS 连接状态" aria-label="WS 连接状态"><i></i>${esc(status)}</span>${monitorWorkspace ? `<span class="ws-cockpit-status" title="${esc(collectionCapability().state === 'available' ? collectionCapability().reason : collectionBlockedResult().error)}" aria-label="${esc(background)}"><i></i>${esc(background)}</span>` : ''}${collectionAction}<button class="ws-cockpit-action" data-ws-action="reconnect" ${state.s5QaOffline ? 'disabled' : ''}>重新连接</button></div>
    </div></div>`;
  }
  function assistDrawerTabMeta(tab) {
    const meta = {
      ai: { title: 'AI 分析', subtitle: '从获准私聊原文提取候选信息，交由人工核对' },
      profile: { title: '客户档案', subtitle: '只补齐已匹配客户的缺失资料，不创建重复客户' },
      reply: { title: '回复建议', subtitle: '翻译与建议仅供预览，发送前由你确认' },
      broadcast: { title: '群发中心', subtitle: '媒体先上传入队，逐个会话确认后发送并留审计' },
      export: { title: '数据导出', subtitle: '导出客户、联系人、群组、消息、分析和媒体索引' },
      diagnostics: { title: '翻译设置', subtitle: '当前聊天的翻译设置与状态' },
    };
    return meta[ASSIST_DRAWER_TABS.has(String(tab)) ? String(tab) : 'ai'] || meta.ai;
  }
  function renderWsAssistTabs() {
    // Accessible tab titles: title="AI 分析", title="客户档案", title="回复建议", title="翻译设置".
    const tabs = [['ai', 'AI 分析'], ['profile', '客户档案'], ['reply', '回复建议'], ['broadcast', '群发中心'], ['export', '数据导出'], ['diagnostics', '翻译设置']];
    return `<nav class="ws-assist-tabs" aria-label="WS 辅助面板" role="tablist">${tabs.map(([key, label]) => {
      const active = state.assistDrawerTab === key;
      return `<button class="ws-assist-tab ${active ? 'active' : ''}" data-ws-action="focus-assist" data-assist-target="${key}" data-assist-drawer-tab="${key}" title="${label}" role="tab" aria-selected="${active ? 'true' : 'false'}">${label}</button>`;
    }).join('')}</nav>`;
  }
  function renderWsFlowStrip() {
    const { fullHistoryCount, discovered, analyzed, profileReady } = wsCollectionPipelineStages();
    const followupCount = Array.isArray(state.followupAlerts) ? state.followupAlerts.length : 0;
    const stages = [
      ['列表同步', discovered, collectorStatusLabel()],
      ['完整历史', fullHistoryCount, fullHistoryCount ? '已载入且核实完整的会话' : '暂无已核实的完整历史'],
      ['AI 分析', analyzed, state.aiEnabled ? '本机历史分析' : 'AI 已关闭'],
      ['档案补齐', profileReady, profileReady ? '只补现有客户空字段' : '等待分析结果'],
      ['跟进任务', followupCount, followupCount ? '已进入任务中心' : '暂无待跟进'],
    ];
    return `<div class="ws-process-rail"><section class="ws-flow-strip" aria-label="采集与跟进流程"><div class="ws-flow-heading"><strong>采集与跟进流程</strong><span>本机历史与当前采集能力分开显示</span></div><div class="ws-flow-stages">${stages.map(([label, value, detail], index) => `<div class="ws-flow-node ${value ? 'has-progress' : ''}"><span class="ws-flow-index">${index + 1}</span><div><strong>${esc(label)}</strong><b>${Number(value).toLocaleString()}</b><small>${esc(detail)}</small></div></div>${index < stages.length - 1 ? '<span class="ws-flow-arrow" aria-hidden="true">›</span>' : ''}`).join('')}</div></section></div>`;
  }
  function captureWorkspaceNavScroll() {
    const node = $('.ws-workspace-nav-list');
    if (node) state.wsWorkspaceNavScroll = { top: Number(node.scrollTop || 0), left: Number(node.scrollLeft || 0) };
  }
  function restoreWorkspaceNavScroll() {
    const node = $('.ws-workspace-nav-list'), saved = state.wsWorkspaceNavScroll;
    if (!node || !saved) return;
    const maxTop = Math.max(0, Number(node.scrollHeight || 0) - Number(node.clientHeight || 0));
    const maxLeft = Math.max(0, Number(node.scrollWidth || 0) - Number(node.clientWidth || 0));
    const top = Math.min(Math.max(0, saved.top), maxTop), left = Math.min(Math.max(0, saved.left), maxLeft);
    if (Math.abs(Number(node.scrollTop || 0) - top) > 0.5) node.scrollTop = top;
    if (Math.abs(Number(node.scrollLeft || 0) - left) > 0.5) node.scrollLeft = left;
  }
  function renderWsWorkspaceNav() {
    // CSS contract: .ws-workspace-nav.is-collapsed keeps the WebView anchor
    // mounted while only the secondary navigation rail changes width.
    const collapsed = Boolean(state.wsWorkspaceNavCollapsed);
    const active = WS_WORKSPACE_VIEW_IDS.has(state.wsWorkspaceView) ? state.wsWorkspaceView : defaultWorkspaceView;
    const navItems = WS_WORKSPACE_VIEW_META.map(item => `<button type="button" class="ws-workspace-nav-item ${item.id === active ? 'active' : ''}" ${item.opensCustomerCenter ? 'data-ws-customer-master' : `data-ws-workspace-view="${item.id}"`} aria-current="${item.id === active ? 'page' : 'false'}" title="${esc(item.label)} · ${esc(item.hint)}"><span class="ws-workspace-nav-icon" aria-hidden="true"><svg class="zk-icon" viewBox="0 0 24 24" focusable="false"><use href="#i-${esc(item.icon)}"/></svg></span><span class="ws-workspace-nav-copy"><strong>${esc(item.label)}</strong><small>${esc(item.hint)}</small></span></button>`).join('');
    return `<aside class="ws-workspace-nav ${collapsed ? 'is-collapsed' : ''}" aria-label="${esc(workspaceTitle)} 功能导航"><div class="ws-workspace-nav-heading"><span class="ws-workspace-nav-mark">WS</span><div><strong>${esc(workspaceTitle)}</strong><small>知客 · 运营工作区</small></div><button type="button" class="ws-workspace-nav-toggle" data-ws-action="toggle-workspace-nav" aria-expanded="${collapsed ? 'false' : 'true'}" title="${collapsed ? '展开 WS 工作区导航' : '收起 WS 工作区导航'}">${collapsed ? '›' : '‹'}</button></div><nav class="ws-workspace-nav-list">${navItems}</nav><div class="ws-workspace-nav-foot"><span class="ws-workspace-nav-status" title="${esc(collectionCapability().state === 'available' ? collectionCapability().reason : collectionBlockedResult().error)}"><i></i><span>${!monitorWorkspace && window.customElements?.get('zhike-archive-status')?'<zhike-archive-status></zhike-archive-status>':esc(collectorStatusLabel())}</span></span><button type="button" class="ws-workspace-return" data-ws-action="return-zhike" title="返回知客"><span aria-hidden="true">↩</span><span>返回知客</span></button></div></aside>`;
  }
  function groupDirectoryState() {
    const page = wsWorkspacePageState('groups');
    page.groupFilters ||= { identity: hasLinkedDirectory() ? 'verified' : 'all', monitoring: 'all', memberCount: 'all', permission: 'all', collection: 'all' };
    page.selectedGroupIds ||= [];
    return page;
  }
  function cancelGroupAliasPress() {
    groupAliasPress?.listeners.abort();
    groupAliasPress = null;
  }
  function holdGroupAliasButton(event) {
    if (!monitorWorkspace || state.wsWorkspaceView !== 'groups' || !event.isTrusted || event.button !== 0 || !event.isPrimary) return;
    const button = event.target?.closest?.('button[data-ws-action="group-directory-save-alias"]');
    if (!button || button.disabled) return;
    cancelGroupAliasPress();
    const context = groupMonitorContext();
    const groupId = button.dataset.groupId;
    const pointerId = event.pointerId;
    const listeners = new AbortController();
    const press = {
      listeners,
      owns: () => ownsWorkspace() && state.wsWorkspaceView === 'groups' && contextCurrent(context)
        && !state.accountBusy && button.isConnected && groupDirectoryState().detailGroupId === groupId,
    };
    groupAliasPress = press;
    const finish = end => {
      if (end.type !== 'blur' && end.pointerId !== pointerId) return;
      listeners.abort();
      // Let the browser finish dispatching the click before replacing the button.
      setTimeout(() => {
        if (groupAliasPress !== press) return;
        cancelGroupAliasPress();
        if (press.pendingRender && press.owns()) render(press.pendingRender);
      }, 0);
    };
    document.addEventListener('pointerup', finish, { capture: true, signal: listeners.signal });
    document.addEventListener('pointercancel', finish, { capture: true, signal: listeners.signal });
    window.addEventListener('blur', finish, { signal: listeners.signal });
  }
  const groupReading = monitorWorkspace ? window.ZhikeWsGroupReading?.create({
    getScope: () => {
      if (!state.active || state.wsWorkspaceView !== 'groups' || getHost()?.state?.view !== workspaceRoute) return null;
      const selected = groupDirectoryState().detailGroupId;
      if (!selected) return null;
      const context = captureContext('');
      const group = state.groupCatalog?.find(row => text(row.groupJid) === selected && String(row.accountId) === context.accountId);
      return group ? { ...context, groupJid: selected } : null;
    },
    request: (pathname, scope) => api(pathname, {}, scope),
    redraw: () => render({ skipNativeResize: true }),
    download: csv => {
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'zhike-group-reading-' + new Date().toISOString().slice(0, 10) + '.csv';
      anchor.rel = 'noopener';
      try { anchor.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    },
  }) : null;
  function groupDirectoryRows() {
    // The catalog is the existing account-scoped service snapshot. Do not
    // derive permissions or collection progress from group membership/status.
    const collectionByGroup = new Map((state.conversations || []).map(row => [text(row.externalId || row.groupJid), text(row.collectionStatus)]));
    const monitor = state.groupMonitor;
    const profile = monitor?.profile?.accountId === state.activeAccountId ? monitor.profile : null;
    const targets = new Map((profile?.targets || []).map(target => [target.groupJid, target]));
    return (Array.isArray(state.groupCatalog) ? state.groupCatalog : [])
      .filter(item => String(item.accountId || '') === String(state.activeAccountId))
      .map(item => {
        const rawCount = item.participantCount ?? item.memberCount;
        const count = rawCount != null && rawCount !== '' && Number.isFinite(Number(rawCount)) && Number(rawCount) > 0 ? Number(rawCount) : null;
        const permission = typeof item.permissions === 'string' ? text(item.permissions) : text(item.sendPermission || item.messagePermission);
        const target = targets.get(item.groupJid);
        const monitoring = target?.enabled ? (profile.enabled ? 'enabled' : 'paused') : target ? 'stopped' : 'unconfigured';
        const identity = item.identityStatus === 'verified' ? 'verified' : 'unverified';
        const directoryId = text(item.groupJid || item.id);
        const namePending = identity === 'verified' && !text(item.verifiedName);
        const catalogName = text(item.groupName || item.name);
        const directoryName = text(item.alias || item.verifiedName || (catalogName.toLowerCase() === directoryId.toLowerCase() ? '' : catalogName))
          || (namePending ? '已核实群组' : directoryId);
        return { ...item, directoryId, directoryName, namePending, identity, monitoring, target, directoryCount: count, directoryPermission: permission || '未提供', directoryCollection: text(item.collectionStatus || item.data?.collectionStatus || collectionByGroup.get(text(item.groupJid))) || '未提供' };
      }).filter(item => item.directoryId);
  }
  function groupDirectoryWindow() {
    const page = groupDirectoryState(), allRows = groupDirectoryRows(), filters = page.groupFilters;
    const selected = new Set(page.selectedGroupIds);
    const rows = allRows.filter(item => {
      if (page.showSelectedOnly && !selected.has(item.directoryId)) return false;
      if (filters.identity !== 'all' && item.identity !== filters.identity) return false;
      if (filters.monitoring !== 'all' && item.monitoring !== filters.monitoring) return false;
      const count = item.directoryCount;
      if (filters.memberCount === 'known' && count == null || filters.memberCount === 'unknown' && count != null) return false;
      if (filters.memberCount === 'under50' && (count == null || count >= 50)) return false;
      if (filters.memberCount === '50to199' && (count == null || count < 50 || count >= 200)) return false;
      if (filters.memberCount === '200plus' && (count == null || count < 200)) return false;
      if (filters.permission !== 'all' && item.directoryPermission !== filters.permission) return false;
      if (filters.collection !== 'all' && item.directoryCollection !== filters.collection) return false;
      return true;
    });
    return { ...workspaceListWindow(rows, 'groups'), allRows, selected };
  }
  const GROUP_DIRECTORY_MONITOR_LABELS = Object.freeze({ enabled: '已启用', paused: '配置已暂停', stopped: '已停止', unconfigured: '未配置' });
  const GROUP_DIRECTORY_EVIDENCE_LABELS = new Map([
    ['web-dom-controls', '页面筛选控件'], ['web-dom-group-search', '群组搜索界面'], ['web-dom-visible-list', '可见聊天列表'],
    ['web-dom-opened-group', '已打开的群组页面'], ['web-dom-incremental-list', '列表变动观测'], ['native-catalog', '本机采集会话'],
  ]);
  function renderGroupDirectorySyncEvidence() {
    const monitor = state.groupMonitor;
    const { catalogSync, catalogError } = monitor;
    const discovery = displayedGroupDiscovery();
    const capability = collectionCapability();
    const ready = activeAccount() && !state.networkStatus && canDiscoverMonitorGroups();
    const automatic = state.s5QaOffline || state.networkStatus ? '同步暂停'
      : !ready ? '等待专用采集会话'
        : discovery?.automaticVisit && discovery.state === 'awaiting-commit' ? '已核实，等待保存回执'
        : discovery?.automaticVisit && groupDiscoveryRunning() ? '正在自动核实群组'
        : capability.automaticGroupIdentityVerification ? '自动核实群组已开启'
        : capability.groupIdentityVerification !== true ? '只读发现 · 批量核实不可用'
        : capability.groupDirectoryLayoutRevision ? '只读发现已就绪' : '会话就绪时自动发现';
    const date = displayTime(catalogSync?.lastVerifiedAt) || '尚无保存记录';
    const syncedAt = displayTime(catalogSync?.lastSyncAt) || '未有同步回执';
    const metric = (title, value) => `<div><dt>${title}</dt><dd>${Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—'}</dd></div>`;
    if (hasLinkedDirectory()) {
      return `<dl class="ws-group-sync-metrics">${metric('已保存群组', catalogSync?.catalogGroupCount)}${metric('已核实标识', catalogSync?.verifiedGroupCount)}${metric('待核实目录记录', catalogSync?.unverifiedGroupCount)}</dl>
        <p class="ws-muted">来源 · 专用 WS 群目录回包 · 最近保存 ${esc(date)}</p>${catalogError ? '<p role="alert">' + esc(catalogError) + '</p>' : ''}`;
    }
    const observed = Number.isSafeInteger(discovery?.observedRows) ? `单屏最多观察到 ${discovery.observedRows} 行聊天` : '';
    const pending = Number.isSafeInteger(discovery?.unidentifiedGroupRows) ? `单屏最多 ${discovery.unidentifiedGroupRows} 行待核实` : '';
    const scanCoverage = catalogSync?.lastVerifiedAt ? catalogSync.lastEvidenceCompleteness : '';
    const coverage = scanCoverage === 'partial' ? '部分覆盖' : scanCoverage === 'bounded-scan-complete' ? '已读取本次可见范围' : '范围待核实';
    const adapter = discovery?.adapter;
    const adapterSource = GROUP_DIRECTORY_EVIDENCE_LABELS.get(adapter?.id);
    const savedSource = GROUP_DIRECTORY_EVIDENCE_LABELS.get(catalogSync?.lastEvidenceSource);
    const locale = { en: '英语', 'zh-hans': '简体中文', 'zh-hant': '繁体中文', zh: '中文', es: '西班牙语', pt: '葡萄牙语', fr: '法语', de: '德语', other: '其他' }[adapter?.locale];
    const layout = { 'pane-side': '侧栏布局', semantic: '语义列表布局' }[adapter?.layout];
    const certainty = { 'scope-verified': '已核实读取范围', 'bounded-observation': '仅限本次观测范围' }[adapter?.confidence];
    const adaptive = capability.adaptiveGroup;
    const capture = adaptive?.dom === 'ready' ? '网页列表适配已就绪' : '网页列表能力待核实';
    const support = adaptive ? [
      adaptive.accessibility === 'dom-semantics-only' ? '页面无障碍语义' : '',
      adaptive.officialApi === 'unsupported' ? '未配置官方接口' : '',
      adaptive.ocr === 'classification-only' ? '本机文字识别仅辅助分类' : adaptive.ocr === 'unsupported' ? '本机文字识别不可用' : '',
      adaptive.visualModel === 'unsupported' ? '未启用本机视觉模型' : '',
      adaptive.members === 'visible-authorized-only' ? '仅观测授权群组的可见成员' : '',
      adaptive.receipts === 'unsupported' ? '已读回执不可用' : '',
    ].filter(Boolean).join(' · ') : '';
    return `<p class="ws-group-sync-state"><strong>${automatic}</strong><span>目录覆盖 · ${coverage}</span><span>最近同步 · ${esc(syncedAt)}</span><span>最近保存核验证据 · ${esc(date)}</span></p>
      <dl class="ws-group-sync-metrics">${metric('已保存群组', catalogSync?.catalogGroupCount)}${metric('已核实标识', catalogSync?.verifiedGroupCount)}${metric('待核实目录记录', catalogSync?.unverifiedGroupCount)}${showingPendingGroupDirectory() && discovery?.isVerification ? '' : metric('本次核实群组', discovery?.verifiedGroupCount)}</dl>
      ${observed || pending ? `<p class="ws-muted">${[observed, pending].filter(Boolean).join(' · ')}</p>` : ''}
      ${catalogError ? `<p class="ws-error-line" role="alert">${esc(catalogError)}</p>` : ''}
      <details><summary>识别能力与来源</summary><p>${capture}${support ? ` · ${support}` : ''}</p>
      ${savedSource ? `<p>最近保存来源 · ${savedSource}</p>` : ''}
      ${adapterSource ? `<p>${[`本次使用 ${adapterSource}（版本 ${adapter.version}）`, locale || '语言待核实', adapter.edition === 'business-observed' ? '观察到 Business 标记' : '版本类型待核实', layout, certainty].filter(Boolean).join(' · ')}</p>` : ''}</details>`;
  }
  async function readAutomaticMembers() {
    const page = groupDirectoryState(), groupJid = page.detailGroupId, context = groupMonitorContext();
    if (!groupJid || !groupDirectoryRows().some(row => row.directoryId === groupJid && row.target?.enabled)) return;
    const request = page.memberRequest = {};
    let snapshot;
    try {
      const result = await api('/api/ws/linked-directory', {method:'POST',body:JSON.stringify({action:'memberSnapshot', groupJid})}, context);
      const d = result.diagnostics;
      snapshot = {members:result.members, message:result.pending ? '等待自动识别回包' :
        `自动识别 ${result.members.length} 人 · ${displayTime(result.at)} · 手机号与 LID 配对 ${d.mappedPairs} 对，合并重复行 ${d.collapsedPairs} 对 · 创建者字段${d.ownerProvided ? '已提供' : '未提供'}，匹配 ${d.ownerMatches} 人 · 群主角色标记 ${d.explicitSuperadmins} 人`};
      if (result.filing) snapshot.message += ` · 自动建档 ${result.filing.created}，关联已有客户 ${result.filing.linked}，已有关联 ${result.filing.known}，跳过或待核实 ${result.filing.skipped}`;
    } catch (error) { snapshot = {message:error.message}; }
    if (contextCurrent(context) && state.wsWorkspaceView === 'groups' && page.memberRequest === request && page.detailGroupId === groupJid) {
      page.memberSnapshot = {...snapshot, context, groupJid};
      render({skipNativeResize:true});
    }
  }
  function readingToday(){
    const date=new Date();return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  }
  function readingWorkspace(page){
    const group=page.readingGroup||'', day=page.readingDay||readingToday();
    return `<section class="ws-workspace-card"><div class="ws-workspace-list-controls"><label>群组 <select data-reading-group><option value="">选择群组</option>${(page.readingGroups||[]).map(row=>'<option value="'+esc(row.id)+'" '+(group===row.id?'selected':'')+'>'+esc(row.name||row.id)+'</option>').join('')}</select></label>
      <label>统计日期 <input type="date" data-reading-day value="${esc(day)}"></label></div>
      ${page.error?'<p role="alert">'+esc(page.error)+'</p>':''}
      ${group?designatedReadingPanel(group,page):'<p>请选择已启用监测的普通群组。</p>'}</section>`;
  }
  async function readDesignated(page,action,key=''){
    const context=groupMonitorContext(),groupJid=page.readingGroup,day=page.readingDay||readingToday();
    const request=page.readingRequest={};
    try{
      const result=await api('/api/ws/linked-directory',{method:'POST',body:JSON.stringify({action,groupJid,messageId:key,day})},context);
      if(contextCurrent(context)&&page.readingRequest===request&&page.readingGroup===groupJid&&result.groupJid===groupJid&&result.accountId===context.accountId&&result.day===day){
        page.designatedReads=result;page.error='';render({skipNativeResize:true});
      }
    }catch(error){if(contextCurrent(context)&&page.readingRequest===request){page.designatedReads=null;page.error=error.message;render({skipNativeResize:true});}}
  }
  function designatedReadingPanel(jid,page){
    const report=page.designatedReads;
    const current=report?.day===(page.readingDay||readingToday()) && report?.groupJid===jid && report.accountId===groupMonitorContext().accountId ? report : null;
    const button=(action,label)=>`<button type="button" class="btn small" data-ws-action="designated-reading-${action}" data-group-id="${esc(jid)}">${label}</button>`;
    if(!current)return button('list','指定群消息阅读统计');
    const choices=new Map([...current.tasks,...current.own].map(row=>[row.id,row]));
    const selected=current.messageId, tracked=current.tasks.find(row=>row.id===selected);
    return `<section><strong>指定群消息阅读统计</strong> ${button('list','刷新消息')}
      ${!choices.size?'<p>等待专用连接观察到本账号发出的群消息。</p>':`<label>自发群消息 <select data-designated-message><option value="">选择消息</option>${[...choices.values()].map(row=>'<option value="'+esc(row.id)+'" '+(row.id===selected?'selected':'')+'>'+esc(displayTime(row.sentAt))+' · '+esc(row.id)+'</option>').join('')}</select></label>
      ${button('report','查看已读客户')} ${button('start','统计所选消息')} ${tracked?.active?button('stop','停止统计'):''}`}
      ${tracked?`<p>${tracked.active?'正在统计':'已停止统计'} · 已确认 ${current.readers.length} 位客户</p><table class="ws-group-table"><thead><tr><th>客户</th><th>号码</th><th>阅读时间</th></tr></thead><tbody>${current.readers.map(row=>'<tr><td>'+esc(row.name)+'</td><td>'+esc(row.phone||'未提供')+'</td><td>'+esc(displayTime(row.readAt))+'</td></tr>').join('')}</tbody></table>`:''}
      <small>仅列出所选日期已核实的客户阅读回执。专用 WS 通讯录白名单成员已排除。</small></section>`;
  }
  function renderGroupDirectoryDetail(detail, page, locked) {
    const aliases = Array.isArray(detail.aliases) ? detail.aliases.map(row => text(row?.name)).filter(name => name && name !== detail.verifiedName).slice(0, 20) : [];
    const verified = detail.identity === 'verified';
    const target = detail.target;
    const evidence = GROUP_DIRECTORY_EVIDENCE_LABELS.get(detail.evidenceSource);
    const anomaly = { 'title-conflict': '同次观测出现不同名称', 'list-limit': '已达本次读取上限', 'scan-interrupted': '读取中断' }[detail.anomaly];
    const canGrant = !locked && !state.networkStatus && collectionReady('groupMonitoring');
    const alias = page.aliasDraft?.groupJid === detail.directoryId ? page.aliasDraft.value : text(detail.alias);
    const aliasLocked = state.groupMonitor.busy || state.accountBusy;
    const snapshot = page.memberSnapshot;
    const settings = getHost()?.state?.settings || {};
    const channel = window.ZhikeBusinessRules.boundChannel(getHost()?.state, detail.data?.crmChannel);
    const configured = settings.optionLists?.sources;
    const channels = [...new Set([channel,...(Array.isArray(configured) ? configured :
      ['单导','群粉',...(settings.sourceDefinitions || []).filter(s=>s.enabled!==false).map(s=>s.name)])].filter(Boolean))];
    const channelControl = verified ? `<label>建档渠道 <select data-ws-group-channel="${esc(detail.directoryId)}">
      <option value="" disabled ${channel ? '' : 'selected'}>选择渠道</option>${channels.map(s=>`<option value="${esc(s)}" ${s===channel?'selected':''}>${esc(s)}</option>`).join('')}</select></label>` : '';
    const visible = snapshot?.groupJid === detail.directoryId && contextCurrent(snapshot.context);
    const roster = verified && target?.enabled ? `<section><strong>群成员自动识别</strong>
      ${visible ? `<span role="status">${esc(snapshot.message)}</span>
        <ul style="max-height:18rem;overflow:auto">${(snapshot.members || []).map(member => `<li>${member.name ? esc(member.name) + ' · ' : ''}${esc(member.id.endsWith('@lid') ? 'LID ' + member.id.split('@')[0] : '+' + member.id.split('@')[0])} · ${member.role === 'superadmin' ? '群主' : member.role === 'admin' ? '管理员' : '成员'}</li>`).join('')}</ul>` : ''}</section>` : '';
    return `<aside class="ws-group-detail-panel" aria-label="群组详情" data-ws-detail-group="${esc(detail.directoryId)}"><div class="ws-card-heading"><strong>${esc(detail.directoryName)}</strong><button type="button" class="btn small" data-ws-action="group-directory-detail" data-group-id="${esc(detail.directoryId)}">收起详情</button></div>
      <dl><dt>群组标识</dt><dd>${esc(detail.directoryId)}</dd><dt>核验状态</dt><dd>${verified ? '已核实' : '待核实'}</dd>
      <dt>最近核实群名</dt><dd>${esc(detail.verifiedName || (detail.namePending ? 'WhatsApp 尚未提供可确认的群名' : '未提供'))}</dd><dt>历史核实名称</dt><dd>${esc(aliases.join('、') || '未提供')}</dd>
      <dt>首次核实</dt><dd>${esc(displayTime(detail.firstVerifiedAt) || '未提供')}</dd><dt>最近核实</dt><dd>${esc(displayTime(detail.lastVerifiedAt) || '未提供')}</dd>
      <dt>证据范围</dt><dd>${detail.completeness === 'bounded-scan-complete' ? '本次可见范围' : detail.completeness === 'partial' ? '部分覆盖' : '未提供'}</dd>
      ${evidence ? `<dt>核验来源</dt><dd>${evidence}${detail.adapterVersion === 1 ? ' · 版本 1' : ''}</dd>` : ''}${typeof anomaly === 'string' ? `<dt>观测异常</dt><dd>${anomaly}</dd>` : ''}
      <dt>群组说明</dt><dd>${esc(detail.description || detail.data?.description || '未提供')}</dd><dt>成员数量</dt><dd>${detail.directoryCount ?? '未提供'}</dd>
      <dt>发言权限</dt><dd>${esc(detail.directoryPermission)}</dd><dt>采集状态</dt><dd>${esc(detail.directoryCollection)}</dd><dt>监测配置</dt><dd>${GROUP_DIRECTORY_MONITOR_LABELS[detail.monitoring]}</dd></dl>
      ${verified ? `<div class="ws-group-alias-control"><label>本机别名<input data-ws-group-alias="${esc(detail.directoryId)}" aria-label="本机别名" maxlength="120" value="${esc(alias)}" placeholder="留空可清除别名"></label><button type="button" class="btn small" data-ws-action="group-directory-save-alias" data-group-id="${esc(detail.directoryId)}" ${aliasLocked ? 'disabled' : ''}>保存别名</button></div>` : ''}
      ${channelControl}${roster}<div class="ws-runtime-actions">${target?.enabled ? `<button type="button" class="btn small" data-ws-action="group-directory-disable" data-group-id="${esc(detail.directoryId)}" ${locked ? 'disabled' : ''}>停止群组监测</button>` : verified ? `<button type="button" class="btn small" data-ws-action="group-directory-enable" data-group-id="${esc(detail.directoryId)}" ${canGrant ? '' : 'disabled'}>启用群组监测</button>` : ''}</div></aside>`;
  }
  const GROUP_ENABLE_BATCH_LIMIT = 100;
  const groupDirectoryLink = '<button type="button" class="btn small" data-ws-workspace-view="groups" data-ws-group-directory-verified>查看已核实群组</button>';
  function renderGroupDirectory() {
    const page = groupDirectoryState(), windowed = groupDirectoryWindow(), filters = page.groupFilters;
    const options = (values, selected) => values.map(([value, label]) => `<option value="${esc(value)}" ${selected === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
    const actualOptions = key => [['all', '全部'], ...[...new Set(windowed.allRows.map(row => row[key]))].sort().map(value => [value, value])];
    const selected = windowed.allRows.filter(row => windowed.selected.has(row.directoryId));
    const grantable = selected.filter(row => row.identity === 'verified' && !row.target?.enabled).length;
    const allVisibleSelected = windowed.rows.length > 0 && windowed.rows.every(row => windowed.selected.has(row.directoryId));
    const detail = windowed.allRows.find(row => row.directoryId === page.detailGroupId);
    const monitor = state.groupMonitor;
    const link = monitor.linkedDirectory || {};
    const packet = link.packets?.latest;
    const packetLabels = { requested:'等待回包', received:'收到回包', decoded:'解析完成', invalid:'回包结构异常', 'request-failed':'请求失败或超时' };
    const packetLine = packet ? `<small>群目录协议 · 请求 ${Number(link.packets.requests)} 次 · 回包 ${Number(link.packets.replies)} 次 · ${esc(packetLabels[packet.phase] || '')} · ${esc(displayTime(packet.at))} · ${Number(packet.elapsedMs)} ms${packet.phase === 'decoded' ? ' · 有效群 ' + Number(packet.groups) + ' · 无效标识 ' + Number(packet.invalid) + ' · 重复 ' + Number(packet.duplicates) : ''}</small>` : '';
    const linkPanel = state.s5QaOffline ? '' : `<div class="ws-group-filters"><strong>专用 WS · 动态群目录</strong>
      <span role="status">${esc(link.message || '尚未连接')}${link.syncedAt ? ' · 最近刷新 ' + esc(displayTime(link.syncedAt)) + ' · 本次 ' + Number(link.count) + ' 个群' : ''}</span>
      ${window.ZhikeCollectionOverview?.statusLine(link,'专用 WS') || ''}
      ${packetLine}
      ${link.active ? '' : '<label>专用账号号码<input type="tel" data-directory-phone placeholder="含国家码" autocomplete="off"></label>'}
      <button type="button" class="btn small" data-ws-action="linked-directory-${link.active ? 'pause' : 'start'}">${link.active ? '暂停同步' : '连接群目录'}</button>
      ${link.qr ? `<img width="200" height="200" src="${esc(link.qr)}" alt="专用 WS 群目录设备登录二维码">` : ''}</div>`;
    const catalogLoaded = Boolean(monitor.catalogLoadedAt);
    const locked = monitor.busy || state.accountBusy;
    const discoveryBusy = groupDiscoveryRunning();
    const discoveryDisabled = groupDiscoveryActionDisabled(discoveryBusy);
    const linked = hasLinkedDirectory();
    const pendingDirectory = !linked && showingPendingGroupDirectory();
    const discoverButton = `<button type="button" class="btn small ${pendingDirectory ? 'primary' : ''}" data-ws-action="${pendingDirectory ? 'group-directory-verify' : 'group-monitor-discover'}" ${discoveryDisabled ? 'disabled aria-disabled="true"' : ''}>${groupDiscoveryActionLabel(discoveryBusy)}</button>`;
    const verificationHint = collectionCapability().groupIdentityVerification === true
      ? '专用后台会尝试打开可安全核实的群聊，可能改变已读状态。核实不会启用成员监测。核实成功后，专用后台可停留在 WhatsApp 群组列表。'
      : '当前桌面版本暂不支持批量逐群核实。只有取得稳定群组标识的记录才能保存为已核实群组并启用监测。';
    const discoveryFeedback = state.s5QaOffline || linked ? '' : `<div><p class="ws-muted" data-ws-group-discovery role="status">${esc(groupDiscoveryMessage())}</p>${pendingDirectory ? `<div data-ws-group-verification-result>${renderGroupVerificationResult()}</div>` : ''}<div data-ws-group-row-structure>${renderGroupDiscoveryReport()}</div></div>`;
    const canGrant = !locked && !state.networkStatus && collectionReady('groupMonitoring') && grantable > 0 && grantable <= GROUP_ENABLE_BATCH_LIMIT;
    const truncated = windowed.allRows.length === 1000;
    const emptyMessage = !catalogLoaded ? '本机群组目录尚未读取。'
      : pendingDirectory && !windowed.allRows.some(row => row.identity === 'unverified') ? '本机暂无已保存的待核实记录。'
        : filters.identity === 'verified' && !windowed.allRows.some(row => row.identity === 'verified') ? '本机暂无已核实的群组。'
        : windowed.allRows.length ? '当前筛选条件下没有已保存的记录。' : '本机暂无已保存的群组。';
    const nameCounts = new Map();
    for (const item of windowed.allRows) nameCounts.set(item.directoryName, (nameCounts.get(item.directoryName) || 0) + 1);
    const rows = windowed.rows.map(item => `<tr class="${windowed.selected.has(item.directoryId) ? 'is-selected' : ''}">
      <td><input type="checkbox" class="ws-group-selection" data-ws-group-select="${esc(item.directoryId)}" aria-label="选择 ${esc(item.directoryName)}${item.namePending || nameCounts.get(item.directoryName) > 1 ? ` · ${esc(item.directoryId)}` : ''}" ${windowed.selected.has(item.directoryId) ? 'checked' : ''}></td>
      <td><strong>${esc(item.directoryName || '未命名群组')}</strong><small>${esc(item.directoryId)}</small>${item.namePending ? '<small>群名待核实</small>' : ''}</td>
      <td>${esc(accountDisplayName(activeAccount()) || state.activeAccountId)}</td><td>${item.directoryCount == null ? '未提供' : item.directoryCount.toLocaleString()}</td><td>${esc(item.directoryPermission)}</td>
      <td>${item.identity === 'verified' ? '已核实' : '待核实'}</td><td><span class="ws-group-state">${GROUP_DIRECTORY_MONITOR_LABELS[item.monitoring]}</span></td>
      <td>${esc(displayTime(item.lastVerifiedAt || item.lastSeenAt || item.updatedAt) || '未提供')}</td>
      <td><button type="button" class="btn small" data-ws-action="group-directory-detail" data-group-id="${esc(item.directoryId)}" aria-expanded="${page.detailGroupId === item.directoryId ? 'true' : 'false'}">${page.detailGroupId === item.directoryId ? '收起' : '查看'}</button></td></tr>`).join('');
    return `<section class="ws-workspace-card ws-group-directory zk-surface">${linkPanel}
      <div class="ws-card-heading"><div><strong>群组同步</strong><span>从当前已登录的 WhatsApp 账号发现群组，核实后保存到目录。</span></div>${pendingDirectory || linked ? '' : `<div class="ws-runtime-actions">${discoverButton}${state.s5QaOffline ? '' : '<button type="button" class="btn small" data-ws-workspace-view="groups" data-ws-group-directory-pending>从 WhatsApp 核实群组</button>'}</div>`}</div>
      <div data-ws-group-directory-sync>${renderGroupDirectorySyncEvidence()}</div>
      ${pendingDirectory ? '' : discoveryFeedback}
      <div class="ws-card-heading"><div><strong>${filters.identity === 'verified' ? '已核实群组目录' : '群组目录'}</strong><span>${catalogLoaded ? `已加载 ${windowed.allRows.length} 个本机群组` : '查看本机保存的群组'}</span></div></div>
      ${truncated ? '<p class="ws-muted">当前列表已达读取上限，搜索和筛选只覆盖已加载的记录。</p>' : ''}
      <div class="ws-group-filters ws-workspace-list-controls">
        <label>搜索群组<input id="wsWorkspaceSearch-groups" data-ws-workspace-search="groups" type="search" aria-label="搜索群组" maxlength="160" value="${esc(page.filter)}" placeholder="名称、别名或群组标识"></label>
        <label>所属账号<select data-ws-group-filter="accountId">${(state.accounts || []).map(account => `<option value="${esc(account.id)}" ${String(account.id) === String(state.activeAccountId) ? 'selected' : ''}>${esc(accountDisplayName(account))}</option>`).join('')}</select></label>
        <label>核验状态<select data-ws-group-filter="identity">${options([['all', '全部'], ['verified', '已核实'], ['unverified', '待核实']], filters.identity)}</select></label>
        <label>监测状态<select data-ws-group-filter="monitoring">${options([['all', '全部'], ...Object.entries(GROUP_DIRECTORY_MONITOR_LABELS)], filters.monitoring)}</select></label>
        <label>成员数量<select data-ws-group-filter="memberCount">${options([['all', '全部'], ['known', '已提供'], ['unknown', '未提供'], ['under50', '50 人以下'], ['50to199', '50–199 人'], ['200plus', '200 人及以上']], filters.memberCount)}</select></label>
        <label>发言权限<select data-ws-group-filter="permission">${options(actualOptions('directoryPermission'), filters.permission)}</select></label>
        <label>采集状态<select data-ws-group-filter="collection">${options(actualOptions('directoryCollection'), filters.collection)}</select></label>
      </div>
      ${pendingDirectory ? `<section class="ws-group-pending-panel" aria-label="待核实群组"><div class="ws-card-heading"><div><strong>待核实群组</strong><span>${verificationHint}</span></div><div class="ws-runtime-actions">${discoverButton}${groupDirectoryLink}</div></div>${discoveryFeedback}${state.s5QaOffline ? '' : `<div data-ws-unverified-group-names>${renderUnverifiedGroupNames()}</div>`}</section>` : state.s5QaOffline ? '' : `<div data-ws-unverified-group-names>${renderUnverifiedGroupNames()}</div>`}
      ${pendingDirectory ? '<div class="ws-card-heading"><div><strong>本机已保存记录</strong></div></div>' : ''}
      ${monitor.directoryWaiting ? '<p class="ws-muted" role="status">正在处理群组监测设置…</p>' : ''}
      ${monitor.directoryError ? `<p class="ws-error-line" role="alert">${esc(monitor.directoryError)}</p>` : ''}
      <div class="ws-group-batch-bar"><span role="status">${catalogLoaded ? `已选择 <strong>${selected.length}</strong> 条本机记录 · 匹配 ${windowed.matched} 条${selected.length && !pendingDirectory ? ` · ${grantable} 个可启用` : ''}` : '尚无读取结果'}${grantable > GROUP_ENABLE_BATCH_LIMIT && !pendingDirectory ? ' · 每次最多启用 100 个群组' : ''}</span>
        <div><button type="button" class="btn small" data-ws-action="group-directory-selected" ${selected.length || page.showSelectedOnly ? '' : 'disabled'}>${page.showSelectedOnly ? '显示全部群组' : '仅查看已选'}</button><button type="button" class="btn small" data-ws-action="group-directory-copy" ${selected.length ? '' : 'disabled'}>复制所选标识</button><button type="button" class="btn small" data-ws-action="group-directory-clear" ${selected.length ? '' : 'disabled'}>清除选择</button>${pendingDirectory ? '' : `<button type="button" class="btn small primary" data-ws-action="group-directory-enable" ${canGrant ? '' : 'disabled'}>启用所选已核实群组</button>`}</div>
      </div>
      <div class="ws-group-directory-body ${detail ? 'has-detail' : ''}"><div class="ws-group-directory-main"><div class="ws-group-table-wrap"><table class="ws-group-table"><thead><tr>
        <th scope="col"><input type="checkbox" class="ws-group-selection" data-ws-group-select-all aria-label="选择当前页全部群组" ${allVisibleSelected ? 'checked' : ''} ${windowed.rows.length ? '' : 'disabled'}></th>
        <th scope="col">群组名称</th><th scope="col">所属账号</th><th scope="col">成员数量</th><th scope="col">发言权限</th><th scope="col">核验状态</th><th scope="col">监测状态</th><th scope="col">最近记录</th><th scope="col">详情</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="9"><div class="ws-empty">${emptyMessage}</div></td></tr>`}</tbody>
      </table></div><div class="ws-workspace-list-pagination"><span>每页 40 条${catalogLoaded ? ` · 共 ${windowed.matched} 条` : ''}</span><button type="button" class="btn small" data-ws-action="workspace-list-page" data-list-view="groups" data-page-delta="-1" ${windowed.page <= 1 ? 'disabled' : ''}>上一页</button><span>${windowed.page} / ${windowed.pageCount}</span><button type="button" class="btn small" data-ws-action="workspace-list-page" data-list-view="groups" data-page-delta="1" ${windowed.page >= windowed.pageCount ? 'disabled' : ''}>下一页</button></div></div>
      ${detail ? renderGroupDirectoryDetail(detail, page, locked) : ''}</div></section>`;
  }
  function applyGroupDirectoryControl(target) {
    if (state.wsWorkspaceView !== 'groups') return false;
    const page = groupDirectoryState();
    if (target.dataset.wsGroupFilter != null) {
      const key = target.dataset.wsGroupFilter;
      if (key === 'accountId') { void switchAccount(target.value); return true; }
      if (!['identity', 'monitoring', 'memberCount', 'permission', 'collection'].includes(key)) return false;
      page.groupFilters[key] = String(target.value || 'all');
      if (key === 'identity') { page.detailGroupId = ''; page.aliasDraft = null; }
      page.page = 1;
    } else if (target.dataset.wsGroupSelect != null || target.dataset.wsGroupSelectAll != null) {
      const selected = new Set(page.selectedGroupIds);
      const ids = target.dataset.wsGroupSelectAll != null ? groupDirectoryWindow().rows.map(row => row.directoryId) : [String(target.dataset.wsGroupSelect)];
      const valid = new Set(groupDirectoryRows().map(row => row.directoryId));
      for (const id of ids) if (valid.has(id)) { if (target.checked) selected.add(id); else selected.delete(id); }
      page.selectedGroupIds = [...selected];
    } else return false;
    render({ skipNativeResize: true });
    return true;
  }
  async function changeGroupDirectory(action, groupId) {
    if (!ownsWorkspace() || state.wsWorkspaceView !== 'groups' || !isGroupMonitorAccount()) return;
    const monitor = state.groupMonitor;
    if (monitor.busy || state.accountBusy) return;
    const context = groupMonitorContext();
    const pageGeneration = groupDiscoveryPageGeneration;
    const collectorGeneration = collectionCapability().groupDiscoveryGeneration;
    const page = groupDirectoryState();
    const rows = groupDirectoryRows();
    const row = rows.find(item => item.directoryId === groupId);
    const profileId = monitor.profile?.id;
    const profilePaused = monitor.profile?.enabled === false;
    let groupJids;
    if (action === 'enable') {
      if (showingPendingGroupDirectory() || state.networkStatus || !collectionReady('groupMonitoring')) return;
      const selected = new Set(groupId ? [groupId] : page.selectedGroupIds);
      groupJids = rows.filter(item => selected.has(item.directoryId) && item.identity === 'verified' && !item.target?.enabled).map(item => item.directoryId);
      if (!groupJids.length || groupJids.length > GROUP_ENABLE_BATCH_LIMIT) return;
      const effect = profilePaused ? '当前配置已暂停，需继续监测后才会读取。' : '监测可能更新此专用账号的已读状态。';
      if (!window.confirm(`为 ${accountDisplayName(activeAccount())} 启用 ${groupJids.length} 个已核实群组的监测？${effect}`)) return;
    } else if (action === 'save-alias') {
      if (row?.identity !== 'verified' || page.detailGroupId !== groupId || page.aliasDraft?.groupJid !== groupId) return;
    } else if (action === 'disable') {
      if (!row?.target?.enabled || page.detailGroupId !== groupId) return;
    } else return;
    if (!contextCurrent(context)) return;
    const pendingRead = action === 'save-alias' ? null : monitor.readComplete;
    monitor.busy = true;
    monitor.directoryWaiting = Boolean(pendingRead);
    monitor.directoryError = '';
    render({ skipNativeResize: true });
    try {
      if (pendingRead) {
        // Finish applying the old snapshot before mutating monitoring grants.
        await pendingRead;
        if (!contextCurrent(context) || !ownsWorkspace() || state.groupMonitor !== monitor
          || state.wsWorkspaceView !== 'groups' || pageGeneration !== groupDiscoveryPageGeneration) return;
        if (action === 'enable') {
          if (state.networkStatus || !collectionReady('groupMonitoring') || collectionCapability().groupDiscoveryGeneration !== collectorGeneration) {
            monitor.directoryError = '采集会话已变更，请重新确认要启用的群组。';
            return;
          }
          if ((monitor.profile?.enabled === false) !== profilePaused) {
            monitor.directoryError = '群组监测的启动状态已变更，请重新确认。';
            return;
          }
          const verified = new Set(groupDirectoryRows().filter(item => item.identity === 'verified').map(item => item.directoryId));
          if (!groupJids.every(id => verified.has(id))) { monitor.directoryError = '所选群组的核验状态已变更，请重新选择。'; return; }
        } else if (monitor.profile?.id !== profileId || !monitor.profile.targets?.some(target => target.id === row.target.id && target.enabled)) {
          monitor.directoryError = '监测配置已变更，请重新选择要停止的群组。';
          return;
        }
      }
      if (action === 'enable') {
        const { profile, grantedCount } = await api('/api/ws/group-monitors/profiles', {
          method: 'POST', body: JSON.stringify({ enableVerifiedGroups: groupJids }),
        }, context);
        assertContext(context);
        if (!profile?.id || profile.accountId !== context.accountId) throw new Error('本机服务未返回当前账号的监测配置。');
        monitor.profile = profile;
        const grantedIds = new Set(groupJids);
        page.selectedGroupIds = page.selectedGroupIds.filter(id => !grantedIds.has(id));
        if (!page.selectedGroupIds.length) page.showSelectedOnly = false;
        toast(grantedCount ? `已保存 ${grantedCount} 个群组的监测授权` : '所选群组已配置监测');
      } else if (action === 'save-alias') {
        const draft = page.aliasDraft;
        const { group } = await api(`/api/ws/accounts/${encodeURIComponent(context.accountId)}/groups/${encodeURIComponent(groupId)}/alias`, {
          method: 'PATCH', body: JSON.stringify({ alias: draft.value }),
        }, context);
        assertContext(context);
        if (group?.accountId !== context.accountId || group.groupJid !== groupId) throw new Error('本机服务未返回当前群组的别名。');
        monitor.catalog = monitor.catalog.map(item => item.groupJid === groupId ? { ...item, alias: group.alias } : item);
        state.groupCatalog = monitor.catalog.slice(0, 1000);
        if (page.aliasDraft === draft) page.aliasDraft = null;
      } else {
        await api(`/api/ws/group-monitors/${encodeURIComponent(profileId)}/targets/${encodeURIComponent(row.target.id)}/disable`, { method: 'POST', body: '{}' }, context);
        assertContext(context);
      }
      if (action === 'save-alias' && monitor.loading) monitor.catalogRefreshPending = true;
      else await loadGroupMonitor({ silent: true, catalogOnly: action === 'save-alias' });
      assertContext(context);
      if (action === 'save-alias') toast('本机别名已保存');
      else if (action === 'disable') toast('已停止群组监测');
    } catch (error) {
      if (contextCurrent(context)) monitor.directoryError = error.message || '未能保存群组设置，请刷新后重试。';
    } finally {
      monitor.directoryWaiting = false;
      monitor.busy = false;
      if (contextCurrent(context) && state.groupMonitor === monitor) {
        if (monitor.catalogRefreshPending && !monitor.loading) void loadGroupMonitor({ background: true, silent: true, catalogOnly: true });
        if (ownsWorkspace() && state.wsWorkspaceView === 'groups') render({ skipNativeResize: true });
        queueAutomaticGroupDiscovery();
      }
    }
  }
  function workspaceListWindow(rows, view = state.wsWorkspaceView) {
    const page = wsWorkspacePageState(view);
    const source = Array.isArray(rows) ? rows : [];
    const statusOf = item => view === 'accounts' && state.s5QaOffline
      ? S5_QA_OFFLINE_LABEL : String(item.status || item.collectionStatus || item.lastKnownStatus || item.priority || 'unknown');
    const statuses = [...new Set(source.map(statusOf))].sort();
    const query = String(page.filter || '').trim().toLocaleLowerCase();
    const matches = source.filter(item => {
      if (page.statusFilter && page.statusFilter !== 'all' && statusOf(item) !== page.statusFilter) return false;
      if (!query) return true;
      const values = [item.id, item.displayName, item.name, item.title, item.externalId, item.groupJid, item.groupName, item.memberJid, item.memberPhone, item.customerId, item.conversationId, item.lastError, item.reason, item.eventType, item.type, item.detail];
      if (view === 'groups') values.push(item.alias, item.verifiedName, ...(Array.isArray(item.aliases) ? item.aliases.map(entry => entry?.name) : []));
      return values.some(value => String(value || '').toLocaleLowerCase().includes(query));
    });
    const pageSize = 40;
    const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
    page.page = Math.max(1, Math.min(pageCount, Math.floor(Number(page.page) || 1)));
    return { rows: matches.slice((page.page - 1) * pageSize, page.page * pageSize), loaded: source.length, matched: matches.length, page: page.page, pageCount, statuses };
  }
  function renderWorkspaceList(view, rows, renderRows) {
    const page = wsWorkspacePageState(view);
    const windowed = workspaceListWindow(rows, view);
    return `<section class="ws-workspace-list" data-ws-list="${esc(view)}"><div class="ws-workspace-list-controls"><label>搜索 <input id="wsWorkspaceSearch-${esc(view)}" data-ws-workspace-search="${esc(view)}" type="search" maxlength="160" value="${esc(page.filter)}" placeholder="搜索当前已加载记录"></label><label>状态 <select data-ws-workspace-status="${esc(view)}"><option value="all">全部</option>${windowed.statuses.map(value => `<option value="${esc(value)}" ${page.statusFilter === value ? 'selected' : ''}>${esc(value)}</option>`).join('')}</select></label><span role="status">已加载 ${windowed.loaded} 条 · 匹配 ${windowed.matched} 条</span></div><div class="ws-workspace-list-rows">${windowed.rows.length ? renderRows(windowed.rows) : '<p class="ws-muted">当前条件下没有匹配记录。</p>'}</div><div class="ws-workspace-list-pagination"><button type="button" class="btn small" data-ws-action="workspace-list-page" data-list-view="${esc(view)}" data-page-delta="-1" ${windowed.page <= 1 ? 'disabled' : ''}>上一页</button><span>${windowed.page} / ${windowed.pageCount}</span><button type="button" class="btn small" data-ws-action="workspace-list-page" data-list-view="${esc(view)}" data-page-delta="1" ${windowed.page >= windowed.pageCount ? 'disabled' : ''}>下一页</button></div></section>`;
  }
  function renderWorkspaceSummaryRows(rows, kind) {
    const memberAvatar = kind === 'members' ? businessPages?.renderPersonAvatar?.({ size: 'xs' }) || '' : '';
    return rows.map(item => {
      const title = kind === 'groups' ? item.groupName || item.name || item.groupJid : kind === 'members' ? item.memberPhone || item.memberJid : item.title || item.externalId || item.name || item.id;
      const detail = kind === 'groups' ? `${item.groupJid || ''} · ${Number(item.participantCount || 0)} 名成员` : kind === 'members' ? `${item.data?.verifiedGroupName || item.groupName || item.groupJid || ''} · ${item.eventType || item.type || (item.customerId ? '客户 ' + item.customerId : '未关联客户')} · ${displayTime(item.eventAt || item.observedAt || item.lastSeenAt || item.updatedAt)}` : item.detail || item.externalId || item.id || '';
      const identity = `<span class="ws-person-copy"><strong>${esc(title || '未命名')}</strong><small>${esc(detail)}</small></span>`;
      return `<div class="ws-workspace-row">${memberAvatar ? `<div class="ws-person-identity">${memberAvatar}${identity}</div>` : identity}<em>${esc(item.status || item.collectionStatus || 'unknown')}</em></div>`;
    }).join('');
  }
  function applyWorkspaceListFilter(target) {
    const view = target?.dataset?.wsWorkspaceSearch || target?.dataset?.wsWorkspaceStatus;
    if (!WS_WORKSPACE_VIEW_IDS.has(view) || view !== state.wsWorkspaceView) return false;
    const page = wsWorkspacePageState(view);
    const search = target.dataset.wsWorkspaceSearch != null;
    if (search) page.filter = String(target.value || '').slice(0, 160);
    else page.statusFilter = String(target.value || 'all');
    page.page = 1;
    const caret = target.selectionStart;
    render({ skipNativeResize: true });
    if (search) {
      const input = document.getElementById('wsWorkspaceSearch-' + view);
      input?.focus();
      if (Number.isInteger(caret)) input?.setSelectionRange?.(caret, caret);
    }
    return true;
  }
  function groupCatalogStatus() {
    const loadedAt = state.groupMonitor?.catalogLoadedAt;
    return loadedAt ? `本机目录已读取 ${displayTime(loadedAt)}` : '本机目录待读取';
  }
  function workspacePageHeader(meta, account) {
    const page = wsWorkspacePageState(meta.id);
    const catalogPage = monitorWorkspace && ['group-monitor', 'groups'].includes(meta.id);
    const status = meta.id === 'collection' && page.panel === 'results'
      ? allResults.error || (allResults.busy ? '正在读取' : allResults.checkedAt ? '已刷新 '+new Date(allResults.checkedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}) : '等待读取')
      : page.error || (catalogPage && !page.busy ? groupCatalogStatus() : page.status || '尚未刷新');
    return `<div class="ws-workspace-page-heading"><div><span class="ws-workspace-eyebrow">${esc(workspaceTitle)}</span><h2 id="wsWorkspacePageTitle">${esc(meta.label)}</h2><p>${esc(meta.hint)}</p></div><div class="ws-workspace-page-actions">${meta.id === 'collection' ? (page.panel === 'results' ? '<span class="ws-workspace-scope">'+esc(allResults.data?.accounts?.length === 1 ? allResults.data.accounts[0].name : '全部采集账号')+'</span>' : '') : `<span class="ws-workspace-scope">当前账号：${esc(account)}</span>`}<span class="ws-workspace-page-status" aria-live="polite"${catalogPage ? ' data-ws-group-catalog-status' : ''}>${esc(status)}</span><button type="button" class="btn small" data-ws-action="refresh-workspace-page" data-ws-page-refresh="${esc(meta.id)}" ${page.busy ? 'disabled' : ''}>${page.busy ? '刷新中…' : '刷新'}</button></div></div>`;
  }
  async function loadGroupMembers(context = captureContext('')) {
    const accountId = String(context.accountId || 'default');
    state.groupMembers = { accountId, rows: [], enabled: null, error: '' };
    try {
      const result = await api('/api/ws/group-manager/members?limit=1000', {}, context);
      assertContext(context);
      state.groupMembers = { accountId, rows: (Array.isArray(result.members) ? result.members : []).filter(row => String(row.accountId) === accountId), enabled: true, error: '' };
    } catch (error) {
      if (!contextCurrent(context)) return;
      if (error.status === 404 && error.code === 'GROUP_MANAGER_DISABLED') { state.groupMembers = { accountId, rows: [], enabled: false, error: '' }; return; }
      state.groupMembers = { accountId, rows: [], enabled: null, error: String(error.message || '群成员读取失败') }; throw error;
    }
  }
  async function refreshWorkspacePage({ reconcileContacts = true } = {}) {
    const view = state.wsWorkspaceView;
    if (view === 'chat') return;
    const accountId = String(state.activeAccountId);
    const page = wsWorkspacePageState(view, accountId);
    const accountSequence = Number(state.accountLoadSequence || 0);
    if (page.busy && page.refreshAccountSequence === accountSequence) return;
    const refreshGeneration = Number(page.refreshGeneration || 0) + 1;
    page.refreshGeneration = refreshGeneration;
    page.refreshAccountSequence = accountSequence;
    const context = captureContext('');
    const ownsPage = () => page.refreshGeneration === refreshGeneration;
    const currentPageRequest = () => ownsPage() && (view === 'accounts' ? String(state.activeAccountId) === accountId : contextCurrent(context));
    page.busy = true;
    page.error = '';
    page.status = '正在刷新…';
    render();
    try {
      if(monitorWorkspace && view==='group-reading' && state.activeAccountId){
        const result=await api('/api/ws/linked-directory',{method:'POST',body:JSON.stringify({action:'readingGroups'})},context);
        if(!currentPageRequest()||result.accountId!==accountId)return;
        page.readingGroups=result.groups;
        if(!result.groups.some(row=>row.id===page.readingGroup)){page.readingGroup='';page.designatedReads=null;}
        if(page.readingGroup)await readDesignated(page,'readingList',page.designatedReads?.messageId);
      } else if (monitorWorkspace && view === 'settings') {
        await groupExclusionAction('refresh');
        if (state.groupExclusions.error) throw new Error(state.groupExclusions.error);
      } else if (!state.activeAccountId && view !== 'accounts') {
        page.status = '请先选择账号';
        return;
      } else if (view === 'contacts' || view === 'logs') {
        if (!businessPages) throw new Error('业务页面模块未加载，请重新打开应用。');
        if (view === 'contacts' && reconcileContacts && !monitorWorkspace && !state.customerQaWorkspace && activeAccount()?.enabled && activeAccount()?.purpose === 'ordinary') {
          page.reconcileNotice = '';
          try {
            const result = await api('/api/ws/workspace/contacts/reconcile', {method:'POST'}, context);
            assertContext(context);
            if (result.accountId === accountId) page.reconcileNotice = `已自动匹配 ${result.matched} 个私聊，本次新增关联 ${result.linked} 个，补齐 ${result.updated} 份客户档案。`;
          } catch (error) {
            assertContext(context);
            page.reconcileNotice = '自动匹配暂未完成：' + error.message;
          }
        }
        const loading = businessPages.loadDirectory({ view, page, accountId, request: pathname => api(pathname, {}, context), isCurrent: () => contextCurrent(context) });
        render();
        const accepted = await loading;
        assertContext(context);
        if (!accepted) throw new Error(businessPages.directoryState(page).error || '数据已过期，请重新查询。');
      } else if (view === 'accounts') {
        await loadAccounts();
        if (state.error) throw new Error(state.error);
      } else if (view === 'group-monitor') {
        if (isGroupMonitorAccount()) await Promise.all([loadGroupMonitor({ silent: true }), groupExclusionAction('refresh')]);
      } else if (view === 'members') {
        await Promise.all([loadGroupMonitor(), loadGroupMembers(context)]);
      } else if (view === 'groups') {
        await loadGroupMonitor();
        if (state.groupMonitor.error) throw new Error(state.groupMonitor.error);
        if (currentPageRequest() && state.wsWorkspaceView === view) await groupReading?.open();
      } else if (view === 'crm') {
        await Promise.all([loadDataArchive(captureContext(), false), loadHotProfile(captureContext(), false)]);
        if (state.archiveError || state.hotProfileError) throw new Error(state.archiveError || state.hotProfileError);
        await window.ZhikeAiReviewCenter?.refresh?.();
      } else if (view === 'settings') {
        const settings = await api('/api/ws/settings?conversationId=' + encodeURIComponent(state.currentConversationId || ''), {}, context);
        assertContext(context);
        state.settings = core.normalizeTranslationSettings(settings);
        state.aiEnabled = settings.aiEnabled !== false;
      } else {
        // A page refresh reads persisted status. It must not invoke the
        // collection poller, scan WhatsApp or schedule an AI consumer.
        const [run, alerts, queue] = await Promise.all([
          api('/api/ws/collection-runs', {}, context),
          api('/api/ws/followup-alerts?limit=8', {}, context),
          api('/api/ws/ai-jobs?limit=20', {}, context),
        ]);
        assertContext(context);
        state.collectionRun = run.run || null;
        state.summaryLoaded = { collection: true, followups: true, ai: Boolean(queue.stats) };
        if (view === 'collection') {
          page.collectionItems = [];
          page.collectionItemsLoaded = false;
          if (state.collectionRun?.id) {
            const items = await api('/api/ws/collection-items?runId=' + encodeURIComponent(state.collectionRun.id) + '&limit=1000', {}, context);
            assertContext(context);
            page.collectionItems = (items.items || []).filter(item => String(item.accountId) === accountId);
          }
          page.collectionItemsLoaded = true;
        }
        state.followupAlerts = alerts.alerts || [];
        if (queue.stats) state.aiQueueStats = queue.stats;
        if (view === 'ai') await window.ZhikeAiReviewCenter?.refresh?.();
      }
      if (!currentPageRequest()) return;
      page.status = `已刷新 ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    } catch (error) {
      if (currentPageRequest()) { page.error = String(error?.message || '页面刷新失败，请重试。').slice(0, 240); page.status = '刷新失败'; }
    } finally {
      // Release the originating page even after an account/navigation change;
      // a stale request must never strand its Refresh button in busy state.
      if (ownsPage()) page.busy = false;
      if (currentPageRequest() && state.wsWorkspaceView === view) render();
    }
  }
  function renderWorkspaceOperationalOverview() {
    const read = String(wsWorkspacePageState('overview').status || '').startsWith('已刷新');
    const run = state.collectionRun;
    const metrics = [
      ['采集任务', run ? businessPages?.label(run.status) || run.status : '未提供', run ? `任务 ${run.id}` : '尚无任务或未读取'],
      ['已加载跟进提醒', read && state.summaryLoaded?.followups ? state.followupAlerts.length : '—', '当前账号服务返回范围'],
      ['AI 排队任务', read && state.summaryLoaded?.ai ? Number(state.aiQueueStats.queued || 0) : '—', '本机队列状态'],
    ];
    return `<section class="ws-workspace-metrics" aria-label="真实业务状态">${metrics.map(([title, value, note]) => `<div><span>${esc(title)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></div>`).join('')}</section><section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>资料审核</strong><span>候选、冲突与审计从原 CRM 审核服务读取；本页未读取时不显示虚假计数。</span></div><button type="button" class="btn small" data-ws-workspace-view="crm">进入 CRM 审核</button></div></section>`;
  }
  function renderWorkspaceMembers() {
    const memberState = state.groupMembers || {};
    const rows = String(memberState.accountId) === String(state.activeAccountId) ? (memberState.rows || []).filter(row => String(row.accountId) === String(state.activeAccountId)) : [];
    const page = wsWorkspacePageState('members');
    const events = (state.groupMonitor?.events || []).filter(item => String(item.accountId || '') === String(state.activeAccountId));
    return `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>群成员明细</strong><span>查看当前账号已同步的成员记录。请在已核实群组的详情启用成员监测，成员记录以实际观测到的内容为准。</span></div>${groupDirectoryLink}</div>${memberState.error ? `<p class="ws-error-line" role="alert">${esc(memberState.error)}</p>` : ''}${memberState.enabled === false ? '<p class="ws-muted">独立群管理未启用；下方仅显示旧监测历史。</p>' : businessPages ? businessPages.renderLocalFilters('members', rows, page) + businessPages.renderMembers(rows, page) : '<p class="ws-error-line">业务页面模块未加载。</p>'}</section><section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><strong>已加载进退事件</strong><span>仅为既有监测服务已返回的历史范围；审核中不计作确认入群。</span></div>${events.length ? renderWorkspaceSummaryRows(events, 'members') : '<p class="ws-muted">暂无已加载事件。</p>'}</section>`;
  }
  function renderWorkspaceCustomers() {
    if (!businessPages) return '<p class="ws-error-line">业务页面模块未加载。</p>';
    const page = wsWorkspacePageState('crm'), customers = getHost()?.state?.customers;
    if (!Array.isArray(customers)) return '<section class="ws-workspace-card zk-surface"><p class="ws-muted">客户主档尚未加载；请先在知客客户中心读取本机资料。</p></section>';
    const rows = businessPages.customerRows(customers, state.conversations, state.activeAccountId);
    return businessPages.renderLocalFilters('crm', rows, page) + businessPages.renderCustomers(rows, page);
  }
  function renderWorkspaceTaskPage() {
    if (!businessPages) return renderWorkspaceList('tasks', state.followupAlerts || [], rows => renderFollowupAlerts(rows));
    const result = businessPages.renderTasks(state.followupAlerts || [], wsWorkspacePageState('tasks'));
    return (!state.summaryLoaded?.followups ? '<p class="ws-muted" role="status">跟进摘要尚未成功读取；空列表不代表当前账号没有任务。</p>' : '') + result.html + (result.selected ? `<section class="ws-workspace-card zk-surface">${renderFollowupAlerts([result.selected])}</section>` : '');
  }
  function renderWorkspaceReadDirectory(view) {
    if (!activeAccount()) return '<p class="ws-muted">请先添加并选择此工作台的账号。</p>';
    return businessPages ? businessPages.renderDirectory(view, wsWorkspacePageState(view), state.accounts || [], String(state.activeAccountId)) : '<p class="ws-error-line" role="alert">业务页面模块未加载，请重新打开应用。</p>';
  }
  function s5UpdateBridge() {
    const bridge = window.zhikeDesktop;
    if (window.top !== window || window.location?.origin !== 'https://zhike.local' || window.location.pathname !== '/index.html'
      || window.__ZHIKE_S5_UPDATE__?.supported !== true || typeof window.chrome?.webview?.postMessage !== 'function'
      || typeof bridge?.invoke !== 'function') return null;
    return bridge;
  }
  function renderS5UpdateSettings() {
    if (!s5UpdateBridge()) return '';
    return `<section class="ws-workspace-card zk-surface" data-ws-s5-update aria-label="S5 更新"><div class="ws-card-heading"><div><strong>S5 更新</strong><span>在桌面更新窗口查看当前构建、可用更新和安装结果。</span></div><button type="button" class="btn small primary" data-ws-action="s5-update" ${s5Update.pending ? 'disabled' : ''}>${s5Update.pending ? '正在打开更新窗口…' : '检查 S5 更新'}</button></div><p class="ws-muted" role="status" data-ws-s5-update-status>${esc(s5Update.message)}</p></section>`;
  }
  function updateS5UpdateSettings() {
    const card = $('#viewContainer [data-ws-s5-update]');
    if (!card || !s5UpdateBridge()) return;
    const button = $('[data-ws-action="s5-update"]', card);
    button.disabled = s5Update.pending;
    button.textContent = s5Update.pending ? '正在打开更新窗口…' : '检查 S5 更新';
    $('[data-ws-s5-update-status]', card).textContent = s5Update.message;
  }
  async function openS5Update() {
    const bridge = s5UpdateBridge();
    if (!bridge || !ownsWorkspace() || state.wsWorkspaceView !== 'settings' || s5Update.pending) return;
    s5Update.pending = true;
    s5Update.message = '';
    updateS5UpdateSettings();
    try {
      const result = await bridge.invoke('s5-update', {}, { timeoutMs: 10000 });
      s5Update.message = result?.data?.opened === true ? 'S5 更新窗口已打开。' : '未能打开 S5 更新窗口，请重试。';
    } catch (error) {
      s5Update.message = error?.code === 'S5_UPDATE_UNAVAILABLE' ? '当前桌面会话暂时无法打开 S5 更新。'
        : error?.code === 'TIMEOUT' ? '未收到 S5 更新窗口的响应，请重试。' : '未能打开 S5 更新窗口，请重试。';
    } finally {
      s5Update.pending = false;
      updateS5UpdateSettings();
    }
  }
  function renderMonitorWorkspace() {
    if (!isGroupMonitorAccount()) {
      const accounts = state.accounts;
      return `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>群组监测账号</strong><span>选择已创建的监测账号，或添加账号后独立扫码。</span></div><button type="button" class="btn small primary" data-ws-action="create-account">添加监测账号</button>${renderNewNumberLogin()}</div>${renderAccountForm()}${accounts.length ? renderAccountList(accounts) : '<p class="ws-muted">尚未添加群组监测账号。</p>'}</section>`;
    }
    const loginHost = state.groupMonitorLoginVisible ? '<div id="wsBrowserHost" class="ws-browser-host ws-monitor-browser-host" data-ws-monitor-browser><div class="ws-browser-placeholder"><strong>WhatsApp 监测账号页面</strong><span>请在 WhatsApp 页面完成登录。</span></div></div>' : '';
    const running = groupDiscoveryRunning();
    const discoveryDisabled = state.networkStatus || state.accountBusy || state.busy.collector || state.groupMonitor.busy || running || !canDiscoverMonitorGroups() ? 'disabled aria-disabled="true"' : '';
    const discovery = state.groupMonitorLoginVisible ? '' : `<div class="ws-runtime-actions"><button type="button" class="btn small" data-ws-action="group-monitor-discover" ${discoveryDisabled}>${groupDiscoveryActionLabel(running)}</button>${state.s5QaOffline ? '' : '<button type="button" class="btn small" data-ws-workspace-view="groups" data-ws-group-directory-pending>前往群组管理核实</button>'}</div>${state.s5QaOffline ? '' : `<p class="ws-muted" data-ws-group-discovery role="status">${esc(groupDiscoveryMessage())}</p><div data-ws-group-row-structure>${renderGroupDiscoveryReport()}</div><div data-ws-unverified-group-names>${renderUnverifiedGroupNames()}</div>`}`;
    return `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>监测会话</strong><span>${esc(collectorStatusLabel())}</span></div><button type="button" class="btn small" data-ws-workspace-view="accounts">切换账号</button>${renderNewNumberLogin()}</div>${renderCollectorControls()}${loginHost}<p class="ws-muted" data-ws-group-read-receipt-capability="unsupported">采集会话会打开已启用的群组，可能更新该监测账号的已读状态。成员覆盖以可见记录为准。当前无法采集平台已读回执。</p>${state.error ? `<p class="ws-error-line" role="alert">${esc(state.error)}</p>` : ''}${discovery}</section>${state.groupMonitorLoginVisible ? '' : renderGroupMonitorCard() + (businessPages?.renderGroupExclusions(state.groupExclusions) || '')}`;
  }
  function renderWsWorkspacePage(view) {
    const activeView = WS_WORKSPACE_VIEW_IDS.has(view) ? view : defaultWorkspaceView;
    const meta = WS_WORKSPACE_VIEW_META.find(item => item.id === activeView) || WS_WORKSPACE_VIEW_META[0];
    const account = activeAccount() ? accountDisplayName(activeAccount()) : '未选择';
    const run = state.collectionRun || {};
    const stats = state.aiQueueStats || {};
    let body = '';
    if (activeView === 'overview') body = `<section class="ws-workspace-card ws-workspace-welcome zk-surface zk-surface--accent"><span class="ws-workspace-eyebrow">WORKSPACE / OVERVIEW</span><h3>开始今天的客户运营</h3><p>在独立工作区管理账号、查看真实采集记录，并随时回到前台聊天。</p><button type="button" class="btn primary" data-ws-workspace-view="chat">进入前台聊天 <span aria-hidden="true">↗</span></button></section><section class="ws-workspace-metrics" aria-label="已加载工作区概况"><div><span>已加载账号</span><strong>${state.accounts.length || '—'}</strong><small>本机隔离会话</small></div><div><span>已加载会话</span><strong>${state.lastLoadedAt ? (state.conversations || []).length : '—'}</strong><small>${state.lastLoadedAt ? '当前账号本地记录' : '等待读取本地记录'}</small></div></section><section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>工作区入口</strong><span>每项功能拥有独立页面，页面切换保留账号会话。</span></div><span class="ws-status-badge">${esc(workspaceConnectionLabel() || state.wsStatus)}</span></div><div class="ws-workspace-entry-grid">${WS_WORKSPACE_VIEW_META.filter(item => !['overview', 'chat'].includes(item.id)).map(item => `<button type="button" class="ws-workspace-entry zk-surface zk-surface--interactive" data-ws-workspace-view="${item.id}"><span class="ws-workspace-nav-icon" aria-hidden="true"><svg class="zk-icon" viewBox="0 0 24 24" focusable="false"><use href="#i-${esc(item.icon)}"/></svg></span><span><strong>${esc(item.label)}</strong><small>${esc(item.hint)}</small></span><span aria-hidden="true">↗</span></button>`).join('')}</div></section><section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>运行边界</strong><span>仅展示现有业务服务与账号状态。</span></div><span class="ws-status-badge" data-status="disabled">FROZEN</span></div><p class="ws-muted">私聊可由操作员分析，分析结果需审核后应用。</p></section>`;
    else if (activeView === 'accounts') body = `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>账号与连接</strong><span>账号作用域独立，切换保留各账号隔离会话。</span></div><button class="btn small" data-ws-action="create-account">＋ 添加账号</button>${renderNewNumberLogin()}</div>${renderAccountForm()}${state.sharedProfilePairingUnsupported ? '<p class="ws-muted" role="status" data-ws-shared-profile-pairing="unsupported">当前桌面无法验证同一 WhatsApp 登录身份，同账号登录复用暂不可用。</p>' : ''}<div class="ws-workspace-metrics"><div><span>已加载 WS 账号</span><strong>${state.accounts.length}</strong><small>本机隔离会话</small></div><div><span>当前账号</span><strong>${esc(account)}</strong><small>${esc(accountStatusLabel(activeAccount()))}</small></div><div><span>后台状态</span>${monitorWorkspace ? `<strong>${esc(collectorStatusLabel())}</strong><small>独立采集会话，需单独扫码登录</small>` : '<strong><zhike-archive-status></zhike-archive-status></strong><small>各账号的连接和扫码见后台自动采集</small>'}</div></div>${renderCollectorControls()}${activeAccount() ? `<div class="ws-account-purpose-actions"><span>当前用途：${esc(accountPurposeLabel(activeAccount()))}</span><button class="btn small" data-ws-action="change-account-purpose" ${state.accountBusy || state.accountsLoading || state.accountPurposeBusy ? 'disabled' : ''}>${state.accountPurposeBusy ? '正在变更…' : (isGroupMonitorAccount() ? '改为普通账号' : '改为群组监测账号')}</button></div>` : ''}${renderWorkspaceList('accounts', state.accounts, rows => renderAccountList(rows))}</section>`;
    else if (activeView === 'group-monitor') body = renderMonitorWorkspace();
    else if (activeView === 'group-reading') body = readingWorkspace(wsWorkspacePageState('group-reading'));
    else if (activeView === 'groups') body = renderGroupDirectory() + (groupReading?.render() || '');
    else if (activeView === 'members') body = renderWorkspaceMembers();
    else if (activeView === 'collection') body = renderCollectionWorkspace();
    else if (activeView === 'contacts') body = renderWorkspaceReadDirectory('contacts');
    else if (activeView === 'ai') body = `${!monitorWorkspace && window.customElements?.get('zhike-archive-ai')?'<zhike-archive-ai></zhike-archive-ai>':''}<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>前台会话分析队列</strong><span>已匹配私聊的分析任务和处理结果。</span></div><button type="button" class="btn small" data-ws-workspace-view="settings">AI 设置</button></div><div class="ws-workspace-metrics"><div><span>待分析</span><strong>${state.summaryLoaded?.ai ? Number(stats.queued || 0) : '—'}</strong><small>只读队列状态</small></div><div><span>处理中</span><strong>${state.summaryLoaded?.ai ? Number(stats.running || 0) : '—'}</strong><small>当前账号正在分析</small></div><div><span>失败/死信</span><strong>${state.summaryLoaded?.ai ? Number(stats.failed || 0) : '—'}/${state.summaryLoaded?.ai ? Number(stats.deadLetter || 0) : '—'}</strong><small>保留错误证据</small></div></div><p class="ws-muted">未关联客户的聊天留在本机，专用 WS 确认成员后再进入分析。</p>${renderAnalysis()}</section>`;
    else if (activeView === 'crm') body = `${renderWorkspaceCustomers()}<details class="ws-workspace-card zk-surface"><summary>当前会话关联档案与资料补全</summary>${renderDataArchiveSummary()}${renderHotProfile()}</details><section class="ws-workspace-card zk-surface"><p class="ws-muted">CRM 主档是唯一权威来源。普通聊天只匹配已有客户；多匹配进入冲突处理；人工字段不覆盖。AI 候选、来源证据、批准/拒绝及审计继续使用原审核中心。</p></section>`;
    else if (activeView === 'tasks') body = `${renderWorkspaceTaskPage()}<section class="ws-workspace-card zk-surface"><div class="ws-workspace-metrics"><div><span>历史采集任务</span><strong>${esc(run.status || '未提供')}</strong><small>${run.id ? esc(run.id) : '尚无任务或未读取'}</small></div><div><span>已加载待跟进</span><strong>${state.summaryLoaded?.followups ? state.followupAlerts.length : '—'}</strong><small>当前服务返回范围</small></div><div><span>待重试</span><strong>${run.id ? Number(run.retryable || 0) : '—'}</strong><small>未读取不当作成功</small></div></div><button class="btn small" data-ws-action="open-tasks">打开知客任务中心</button></section>`;
    else if (activeView === 'logs') body = renderWorkspaceReadDirectory('logs');
    else if (activeView === 'settings' && monitorWorkspace) body = businessPages?.renderGroupExclusions(state.groupExclusions) || '';
    else if (activeView === 'settings') body = `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>WS 工作区设置</strong><span>只管理当前账号与工作区偏好。</span></div></div><div class="ws-workspace-settings-grid"><div><strong>翻译</strong><p>${esc(state.translationStatus)}</p><button class="btn small" data-ws-action="focus-assist" data-assist-target="diagnostics">打开翻译设置</button></div><div><strong>AI 分析</strong><p>由操作员发起，保存为待审核结果。审核通过后应用到客户档案。</p></div></div></section><section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>会话工具</strong><span>打开现有功能；发送与采集继续遵循原有确认和账号边界。</span></div></div><div class="ws-workspace-settings-grid"><div><strong>手动导入与本地消息</strong><p>使用现有导入、译文与本地消息记录。</p><button type="button" class="btn small" data-ws-action="open-local-tools">打开本地工具</button></div><div><strong>数据导出</strong><p>导出已有客户、群组、消息和媒体索引。</p><button type="button" class="btn small" data-ws-action="focus-assist" data-assist-target="export">打开导出工具</button></div><div><strong>群发中心</strong><p>先生成发送计划，逐个会话人工确认。</p><button type="button" class="btn small" data-ws-action="focus-assist" data-assist-target="broadcast">打开群发中心</button></div></div></section>`;
    if (activeView === 'overview') body = body.replace('<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>工作区入口</strong>', renderWorkspaceOperationalOverview() + '<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>工作区入口</strong>');
    if (activeView === 'settings' && !monitorWorkspace) body += `<section class="ws-workspace-card zk-surface"><div class="ws-card-heading"><div><strong>AI 配置与本机诊断</strong><span>复用现有设置与加密密钥服务，不创建第二套凭据存储。</span></div></div><div class="ws-workspace-settings-grid"><div><strong>GPT / API Key 配置</strong><p>打开原 GPT 本机设置，只显示配置状态与尾号；本页不读取或展示明文密钥。</p><button type="button" class="btn small" data-gpt-action="settings">打开 GPT 本机设置</button></div><div><strong>采集与连接诊断</strong><p>使用原 WS 诊断面板查看实际服务状态；没有可用性能采样时不伪造 CPU 或内存数据。</p><button type="button" class="btn small" data-ws-action="focus-assist" data-assist-target="diagnostics">打开现有运行诊断</button></div></div></section>`;
    if (activeView === 'settings') body = renderS5UpdateSettings() + body;
    const page = wsWorkspacePageState(activeView);
    const pageHint = monitorWorkspace && activeView === 'settings' ? { ...meta, label: '监测设置', hint: '群组监测白名单' } : meta;
    const collectorLogin = activeView === 'collection' && page.panel !== 'results';
    const connectionError = collectorLogin ? '' : monitorWorkspace
      ? (state.error && !activeAccount() ? `<p class="ws-error-line" role="alert">${esc(state.error)}</p>` : '')
      : (state.wsStatus === '连接失败' ? renderWsErrorBanner() : '');
    return activeView === 'chat' ? '' : `<section class="ws-workspace-page-content" data-ws-workspace-page="${esc(activeView)}" data-ws-account-id="${esc(state.activeAccountId)}" aria-busy="${page.busy ? 'true' : 'false'}" aria-labelledby="wsWorkspacePageTitle">${workspacePageHeader(pageHint, account)}${collectorLogin ? '' : renderWorkspaceConnectionNotice()}${connectionError}${activeView === 'collection' || (!monitorWorkspace && ['contacts','accounts'].includes(activeView)) ? '' : collectionCapabilityNotice()}${page.error ? `<p class="ws-error-line" role="alert">${esc(page.error)}</p>` : ''}${body}</section>`;
  }
  function renderWsErrorBanner() {
    if (!state.error) return '';
    const reconnect = state.wsStatus === '连接失败';
    return `<div class="ws-error-banner" role="alert"><span>${esc(state.error)}</span><button class="btn small" data-ws-action="${reconnect ? 'open' : 'retry-load'}" ${state.busy.connection ? 'disabled' : ''}>${reconnect ? '重试打开 WS' : '重试加载'}</button></div>`;
  }
  function assistantChoices(id) {
    const settings=getHost()?.state?.settings;
    const names=(settings?.optionLists?.assistants || []).filter(name=>!window.ZhikeBusinessRules.matchesOption(settings,'assistants',name,'未分配'));
    return `<datalist id="${id}">${names.map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist>`;
  }
  const allResults = {data:null, busy:false, error:'', checkedAt:0, timer:null};
  function viewingAllResults() {
    return ownsWorkspace() && !monitorWorkspace && state.wsWorkspaceView === 'collection'
      && wsWorkspacePageState('collection').panel === 'results';
  }
  async function refreshAllResults() {
    if (!viewingAllResults() || allResults.busy || state.s5QaOffline) return;
    allResults.busy = true;
    allResults.error = '';
    clearTimeout(allResults.timer);
    allResults.timer = null;
    try {
      allResults.data = await api('/api/collection-overview/ordinary-results');
    } catch (error) {
      allResults.error = error.message || '读取采集结果失败';
    } finally {
      allResults.busy = false;
      allResults.checkedAt = Date.now();
      if (viewingAllResults()) {
        render({skipNativeResize:true});
      }
    }
  }
  const resultSections = {
    tools:{id:'', generation:0}, tasks:{id:'', generation:0}
  };
  function resultAccounts() {
    return state.accounts.filter(a => a.enabled !== false && accountPurpose(a) === 'ordinary');
  }
  function resultAccount(section) {
    const accounts = resultAccounts();
    return accounts.find(a => String(a.id) === resultSections[section].id) || (accounts.length === 1 ? accounts[0] : null);
  }
  function resultContext(section) {
    const account = resultAccount(section);
    return account && {section, accountId:String(account.id), generation:resultSections[section].generation};
  }
  function resultAccountPicker(section) {
    const accounts = resultAccounts();
    const selected = resultAccount(section);
    const placeholder = accounts.length === 1 ? '' : '<option value="">'+(accounts.length ? '请选择普通 WS 账号' : '暂无普通 WS 账号')+'</option>';
    const options = accounts.map(a => `<option value="${esc(a.id)}" ${a === selected ? 'selected' : ''}>${esc(accountDisplayName(a))}</option>`).join('');
    return `<label>选择账号 <select data-result-account="${section}" ${accounts.length ? '' : 'disabled'}>${placeholder}${options}</select></label>`;
  }
  function selectResultAccount(section,id) {
    if (!Object.hasOwn(resultSections,section) || !viewingAllResults()) return;
    if (id && !resultAccounts().some(a => String(a.id) === id)) return;
    const previous = resultAccount(section);
    if (previous) {
      const page = wsWorkspacePageState('collection',previous.id);
      clearTimeout(section === 'tools' ? page.ordinaryTimer : page.historyPollTimer);
    }
    resultSections[section].id = id;
    resultSections[section].generation++;
    render({skipNativeResize:true});
  }
  async function loadResultTasks(ctx, historyPage = 1) {
    if (!contextCurrent(ctx)) return;
    const page = wsWorkspacePageState('collection',ctx.accountId);
    const request = page.taskRequest = (page.taskRequest || 0) + 1;
    const current = () => contextCurrent(ctx) && page.taskRequest === request;
    page.taskError = '';
    try {
      const [latest,history] = await Promise.all([
        api('/api/ws/collection-runs',{},ctx),
        api('/api/ws/workspace/audit?category=snapshot&sourceType=ws_collection_runs&page='+historyPage,{},ctx)
      ]);
      if (!current()) return;
      if ((latest.run && latest.run.accountId !== ctx.accountId) || history.accountId !== ctx.accountId
          || !Array.isArray(history.rows) || history.rows.some(r => r.accountId !== ctx.accountId)) throw Error('任务记录的所属账号不匹配');
      const items = latest.run ? await api('/api/ws/collection-items?limit=1000&runId='+encodeURIComponent(latest.run.id),{},ctx) : {items:[]};
      if (!current()) return;
      if (!Array.isArray(items.items) || items.items.some(i => i.accountId !== ctx.accountId || i.runId !== latest.run.id)) throw Error('采集项的所属任务不匹配');
      page.taskData = {run:latest.run,items:items.items,history};
    } catch (error) {
      if (current()) page.taskError = error.message;
    } finally {
      if (current()) render({skipNativeResize:true});
    }
  }
  function renderOrdinaryHistoryLink() {
    const account = resultAccount('tools');
    const heading = '<details class="ws-workspace-card zk-surface" data-collection-fold="account-tools"><summary>账号工具</summary>'+resultAccountPicker('tools');
    if (!account) return heading+'</details>';
    const page = wsWorkspacePageState('collection',account.id);
    const link = page.ordinaryLink?.accountId === account.id ? page.ordinaryLink : {};
    const qr = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(link.qr || '') ? link.qr : '';
    const overview = window.ZhikeCollectionOverview;
    return heading + `
      <button class="btn primary small" data-ws-action="ordinary-chat-import">导入聊天记录补档</button>
      <button class="btn small" data-ws-action="ordinary-history-status">刷新设备状态</button>
      <details data-collection-fold="binding" ${qr ? 'open' : ''}><summary>设备绑定设置</summary>
      <div class="ordinary-binding-fields" data-binding-account="${esc(account.id)}"><label>助理姓名 <input maxlength="80" data-ordinary-assistant list="ordinaryHistoryAssistants" value="${esc(window.ZhikeBusinessRules.inputOption(getHost()?.state?.settings,'assistants',account.displayName || ''))}"></label>${assistantChoices('ordinaryHistoryAssistants')}
      <label>当前账号国际号码 <input type="tel" data-ordinary-history-phone autocomplete="off"></label></div>
      <button class="btn small" data-ws-action="ordinary-history-start">绑定后台设备</button>
      ${qr ? `<img width="224" height="224" src="${qr}" alt="当前普通 WS 后台设备二维码">` : ''}</details>
      ${link.message && link.phase !== 'online' ? `<p role="status">${esc(link.message)}</p>` : ''}
      <details data-collection-fold="receipts"><summary>查看设备同步明细</summary>
      ${overview?.statusLine(link) || ''}${link.phase === 'online' && link.message ? `<p>${esc(link.message)}</p>` : ''}
      ${overview?.coverage(link.coverage) || ''}${overview?.boundaries(link.historyBoundaries) || ''}</details></details>`;
  }
  function renderCollectionWorkspace() {
    const page = wsWorkspacePageState('collection');
    const results = page.panel === 'results';
    const archive=window.customElements?.get('zhike-private-archive')?'<zhike-private-archive></zhike-private-archive>':'';
    if(!monitorWorkspace && window.customElements?.get('zhike-inline-archive')){
      return `<div class="ws-collector-toolbar"><button type="button" class="btn small" data-ws-action="create-account">＋ 添加采集账号</button></div>
        ${state.accountFormOpen?renderAccountForm():''}<zhike-inline-archive></zhike-inline-archive>
        <details data-collection-fold="legacy"><summary>其他采集工具与历史任务</summary>${renderOrdinaryHistoryLink()}${renderResultTasks()}</details>`;
    }
    const menu = archive + `<div class="ws-collector-toolbar"><div class="ws-collector-switch" role="group" aria-label="采集页面">
      <button type="button" data-ws-action="collector-panel" data-collector-panel="login" aria-pressed="${!results}">采集登录</button>
      <button type="button" data-ws-action="collector-panel" data-collector-panel="results" aria-pressed="${results}">采集结果</button>
    </div>${results ? '' : `<button type="button" class="btn primary" data-ws-action="create-account" ${state.accountBusy ? 'disabled' : ''}>＋ 添加采集账号</button>`}</div>`;
    if (results) return menu + renderCollectionResults(page);
    const capability = collectionCapability();
    const board = capability.collectorBoard || state.s5QaOffline;
    const count = state.accounts.filter(account => accountPurpose(account) === 'ordinary' && account.enabled !== false).length;
    const note = capability.backgroundReadVisits
      ? '后台逐个打开已确认已读的私聊并采集消息，跳过未读和状态不明的会话。打开期间收到的新消息可能变为已读。'
      : '后台采集使用独立扫码会话。';
    const blocked = capability.state !== 'available' && !state.s5QaOffline;
    const surface = blocked ? collectionCapabilityNotice() : !count && !state.accountsLoading
      ? '<p class="ws-empty">暂无采集账号。添加账号后即可在这里扫码登录。</p>'
      : board ? '<div class="ws-collector-viewport" data-ordinary-collector-windows aria-label="采集账号登录窗口"></div>'
      : `<div class="ws-collector-fallback">${renderCollectorControls()}<p>${esc(capability.reason || collectorStatusLabel(capability))}</p></div>`;
    return `${menu}${state.accountFormOpen ? renderAccountForm() : ''}<section class="ws-collector-login" data-ws-mode="background" aria-label="采集登录">
      <div class="ws-collector-heading"><div><h3>采集账号</h3>${blocked ? '' : `<p>${esc(note)}</p>`}</div><span>${state.accountsLoading ? '正在加载' : count + ' 个已启用账号'}</span></div>${surface}</section>`;
  }
  function renderCollectionResults(page) {
    const results = allResults.data ? window.ZhikeCollectionOverview.allAccountResults(allResults.data)
      : '<p role="status">'+esc(allResults.error || (state.s5QaOffline ? '离线验收未读取采集结果。' : '正在读取各账号的采集结果…'))+'</p>';
    return `<section class="ws-workspace-card zk-surface"><h3>私聊采集与客户补档</h3>${results}</section>${renderOrdinaryHistoryLink()}${renderResultTasks()}`;
  }
  function renderResultTasks() {
    const account = resultAccount('tasks');
    const heading = '<details class="ws-workspace-card zk-surface" data-collection-fold="tasks"><summary>采集任务与技术诊断</summary>'+resultAccountPicker('tasks');
    if (!account) return heading+'</details>';
    const page = wsWorkspacePageState('collection',account.id);
    const data = page.taskData;
    const run = data?.run;
    const history = data?.history;
    const controls = run && ['created','running','discovering','paused'].includes(run.status)
      ? (run.status !== 'paused' ? '<button class="btn small" data-ws-action="result-task-pause">暂停任务</button> ' : '')+
        '<button class="btn small" data-ws-action="result-task-stop">停止任务</button>' : '';
    const rows = history?.rows || [];
    return heading + `<button class="btn small" data-ws-action="result-task-refresh">刷新任务</button> ${controls}
      ${page.taskError ? '<p role="alert">'+esc(page.taskError)+'</p>' : ''}
      ${data && !page.taskError ? businessPages.renderRunDetails(run,data.items,collectionCapability(account.id)) +
        (data.items.length ? businessPages.renderCollectionItems(data.items) : '') : '<p>等待读取任务记录</p>'}
      <details data-collection-fold="result-task-history"><summary>查看任务历史</summary>${rows.length ?
        '<ul>'+rows.map(r=>'<li>'+esc(displayTime(r.at))+' '+esc(r.action)+' · '+esc(r.outcome)+' · '+esc(r.recordId)+'</li>').join('')+'</ul>' : '<p>暂无已读取的任务历史</p>'}
      ${history?.page > 1 ? '<button class="btn small" data-ws-action="result-task-prev">上一页</button>' : ''}
      ${history?.page < history?.pageCount ? '<button class="btn small" data-ws-action="result-task-next">下一页</button>' : ''}</details>
      <details class="ws-workspace-card zk-surface" data-history-diagnostics><summary>单条私聊测试设备状态</summary><p>使用本机独立配对设备及已核对的私聊。确认该私聊仍为已读后，可请求更早记录。</p><button class="btn small" data-ws-action="paired-history-start">目标私聊已读，采集历史</button> <button class="btn small" data-ws-action="paired-history-status">查看回执</button><p role="status" data-paired-history-result>${esc(page.historyReceipt || '')}</p></details></details>`;
  }
  function renderCollectionCard(showSessionControls = false) {
    const { run, fullHistoryCount, pipeline } = wsCollectionPipelineStages();
    const capability = collectionCapability();
    const available = capability.state === 'available';
    const disabled = collectionControlAttributes('automaticHistory');
    const pipelineHtml = `<div class="ws-collection-pipeline">${pipeline.map(([label, value], index) => `<div class="ws-pipeline-stage ${value ? 'has-progress' : ''}"><span class="ws-pipeline-index">${index + 1}</span><div><strong>${esc(label)}</strong><b>${Number(value).toLocaleString()}</b><small>本机已保存记录</small></div></div>`).join('')}</div><p class="ws-coverage-warning">数量以本机已保存数据为准；采集会话状态与前台聊天连接分别显示。已匹配的私聊可由操作员发起 AI 分析。</p>`;
    const notice = collectionCapabilityNotice();
    const sessionControls = showSessionControls ? renderCollectorControls() : '';
    if (!run) return `<section class="ws-card ws-collection-card" data-assist-section="diagnostics" data-collection-capability="${esc(capability.state)}"><div class="ws-card-heading"><div><strong>采集任务与历史</strong><span>查看本机已有采集记录</span></div></div>${notice}${sessionControls}${pipelineHtml}<button class="btn small primary ws-full-button" data-ws-action="create-collection-run" ${disabled}>新建采集任务</button><button class="btn small" data-ws-action="collect-all-read" ${disabled}>补采完整聊天</button></section>`;
    const pending = Math.max(0, Number(run.total || 0) - Number(run.completed || 0) - Number(run.failed || 0) - Number(run.skipped || 0));
    const controls = run.status === 'paused' ? `<button class="btn small" data-ws-action="resume-collection" ${disabled}>继续任务</button>` : ['created', 'running', 'discovering'].includes(run.status) ? `<button class="btn small" data-ws-action="pause-collection">暂停任务</button><button class="btn small danger" data-ws-action="stop-collection">停止任务</button>` : '';
    return `<section class="ws-card ws-collection-card" data-assist-section="diagnostics" data-run-status="${esc(run.status)}" data-collection-capability="${esc(capability.state)}"><div class="ws-card-heading"><div><strong>采集任务与历史</strong><span>${available ? '任务保存状态' : '历史保存状态'}：${esc(run.status)} · 更新于 ${esc(displayTime(run.updatedAt))}${run.lastSuccessAt ? ` · 上次成功 ${esc(displayTime(run.lastSuccessAt))}` : ''}</span></div><div>${controls}<button class="btn small" data-ws-action="resume-collection-checkpoint" ${disabled}>从断点继续</button><button class="btn small" data-ws-action="collect-all-read" ${disabled}>补采完整聊天</button><button class="btn small" data-ws-action="create-collection-run" ${disabled}>新建任务</button></div></div>${notice}${sessionControls}${pipelineHtml}<div class="ws-collection-stats"><b>${Number(run.completed || 0)}/${Number(run.total || run.discovered || 0)}</b><span>列表已同步</span><b>${Number(run.analyzed || 0)}</b><span>已分析</span><b>${fullHistoryCount}</b><span>完整聊天</span><b>${Number(run.skipped || 0)}</b><span>跳过未读</span><b>${Number(run.retryable || 0)}</b><span>待重试</span><b>${pending}</b><span>待处理</span><b>${Number(run.resumeCount || 0)}</b><span>续采次数</span></div>${run.lastError ? `<p class="ws-error-line">${esc(run.lastError)}</p>` : ''}<p class="ws-muted">任务、checkpoint、消息与原队列保留。已打开的一对一聊天仍可手动采集可见消息。</p></section>`;
  }
  async function loadConversationData(id, redraw = true, parentContext = null) {
    const conversationId = String(id || '');
    const context = { ...(parentContext || captureContext(conversationId)), conversationId };
    if (context.sequence !== Number(state.accountLoadSequence || 0) || context.accountId !== String(state.activeAccountId || 'default')) return;
    if (String(state.currentConversationId || '') !== conversationId && manualAiController) {
      manualAiController.abort();
      state.aiBusy = false;
    }
    selectLocalConversation(conversationId);
    state.analysis = null;
    state.analysisMeta = null;
    state.analysisEligibility = null;
    state.hotProfile = null;
    state.hotProfileError = '';
    state.hotProfileBusy = false;
    state.hotProfileEdits = Object.create(null);
    state.hotProfileColorDraft = '';
    state.crmSyncStatus = '';
    state.historyCoverage = { loaded: 0, total: 0, complete: false };
    state.replies = [];
    state.error = '';
    if (!state.currentConversationId) {
      state.messages = [];
      if (redraw) render();
      return;
    }
    state.loading = true;
    if (redraw) render();
    try {
      const encoded = encodeURIComponent(state.currentConversationId);
      const reviewScope = reviewScopeQuery(manualAnalysisCoverage(activeConversation()));
      const [settings, analyses, replies, eligibility] = await Promise.all([
        api(`/api/ws/settings?conversationId=${encoded}`, {}, context),
        api(`/api/ws/analyses?conversationId=${encoded}&limit=1${reviewScope}`, {}, context),
        api(`/api/ws/replies?conversationId=${encoded}&limit=10`, {}, context),
        api(`/api/ws/analysis-eligibility?conversationId=${encoded}${reviewScope}`, {}, context).catch(() => null),
      ]);
      assertContext(context);
      state.analysisEligibility = eligibility;
      const messageHistory = await loadAllConversationMessages(state.currentConversationId, context);
      assertContext(context);
      state.settings = core.normalizeTranslationSettings(settings);
      state.aiEnabled = settings.aiEnabled !== false;
      state.messages = messageHistory.messages;
      state.historyCoverage = { loaded: messageHistory.loaded, total: messageHistory.total, complete: messageHistory.complete };
      state.analysisMeta = Array.isArray(analyses.analyses) ? analyses.analyses[0] || null : analyses.analysis || null;
      state.analysis = state.analysisMeta?.result || null;
      if (state.analysisMeta) state.analysisRefreshPending.delete(String(state.currentConversationId));
      state.replies = Array.isArray(replies.replies) ? replies.replies : [];
      // The hot-chat profile is intentionally loaded independently of the CRM
      // draft. It is scoped by account + conversation and may not have a
      // customer id yet while the user is still deciding whether to link one.
      const hot = await api(`/api/ws/hot-chat/profile/diagnostics?conversationId=${encoded}&customerId=${encodeURIComponent(text(activeConversation()?.customerId))}`, {}, context).catch(error => ({ profile: null, error: error.message }));
      assertContext(context);
      state.hotProfile = hot.profile || null;
      state.hotProfileError = hot.error || '';
      const archive = await api(`/api/data-archive/customer?accountId=${encodeURIComponent(state.activeAccountId)}&conversationId=${encoded}`, {}, context).catch(error => ({ matched: false, customer: null, records: {}, ws: {}, match: { kind: 'error' }, error: error.message }));
      assertContext(context);
      state.archive = archive;
      state.archiveError = archive.error || '';
      state.hotProfileEdits = Object.create(null);
      seedDraftFromAnalysis();
      state.translationStatus = state.settings.enabled ? `${core.translationMode(state.settings)} · 可按方向关闭` : '翻译已关闭 · 手动翻译仍可用';
      state.lastLoadedAt = nowIso();
    } catch (error) {
      if (contextCurrent(context)) state.error = error.message;
    } finally {
      if (contextCurrent(context)) { state.loading = false; if (redraw) render(); }
    }
  }
  async function loadHotProfile(context = captureContext(), redraw = true) {
    const current = activeConversation();
    if (!current) { state.hotProfile = null; state.hotProfileError = ''; if (redraw) render(); return; }
    state.hotProfileBusy = true;
    if (redraw) render();
    try {
      const encoded = encodeURIComponent(current.id);
      const customerId = encodeURIComponent(text(current.customerId));
      const result = await api(`/api/ws/hot-chat/profile/diagnostics?conversationId=${encoded}&customerId=${customerId}`, {}, context);
      assertContext(context);
      state.hotProfile = result.profile || null;
      state.hotProfileError = '';
      state.hotProfileEdits = Object.create(null);
      state.hotProfileColorDraft = '';
      // Profile refreshes can follow an AI CRM sync. Refresh the read-only
      // archive projection in the same account/conversation scope so the
      // customer card never shows stale business/WS counts.
      void loadDataArchive(context, false);
    } catch (error) {
      if (contextCurrent(context)) {
        state.hotProfileError = String(error?.message || '热聊档案读取失败').slice(0, 240);
        // Keep the last good snapshot visible when a refresh is transiently
        // unavailable; this is safer than replacing a useful profile with an
        // empty state during an offline/WS reconnect.
      }
    } finally {
      if (contextCurrent(context)) { state.hotProfileBusy = false; if (redraw) render(); }
    }
  }
  async function loadDataArchive(context = captureContext(), redraw = true) {
    const current = activeConversation();
    if (!current) { state.archive = null; state.archiveError = ''; if (redraw) render(); return; }
    try {
      const result = await api(`/api/data-archive/customer?accountId=${encodeURIComponent(state.activeAccountId)}&conversationId=${encodeURIComponent(current.id)}`, {}, context);
      assertContext(context);
      state.archive = result;
      state.archiveError = '';
    } catch (error) {
      if (contextCurrent(context)) state.archiveError = String(error?.message || '统一数据档案读取失败').slice(0, 240);
    } finally {
      if (contextCurrent(context) && redraw) render();
    }
  }
  async function saveHotProfileFact(element, locked = false) {
    const current = activeConversation();
    if (!current || state.hotProfileBusy) return;
    const field = text(element?.dataset?.field);
    if (!field) return;
    const value = Object.hasOwn(state.hotProfileEdits, field) ? state.hotProfileEdits[field] : hotProfileFieldValue(state.hotProfile?.fields?.[field]?.value);
    if (!value && !['is_investor'].includes(field)) { toast('请先填写或从聊天分析中得到该资料，再确认。', 'x'); return; }
    const context = captureContext(current.id);
    state.hotProfileBusy = true;
    render();
    try {
      const result = await api('/api/ws/hot-chat/profile/confirm', {
        method: 'POST',
        body: JSON.stringify({ conversationId: current.id, customerId: text(current.customerId), field, value, confidence: 1, evidence: locked ? '人工确认并锁定' : '人工确认', locked }),
      }, context);
      assertContext(context);
      state.hotProfile = result.profile || state.hotProfile;
      state.hotProfileError = '';
      state.hotProfileColorDraft = '';
      delete state.hotProfileEdits[field];
      toast(locked ? `${HOT_PROFILE_LABELS[field] || field}已确认并锁定` : `${HOT_PROFILE_LABELS[field] || field}已确认`);
    } catch (error) {
      if (contextCurrent(context)) { state.hotProfileError = error.message || '热聊资料保存失败'; toast(state.hotProfileError, 'x'); }
    } finally {
      if (contextCurrent(context)) { state.hotProfileBusy = false; render(); }
    }
  }
  async function saveHotProfileColor() {
    const current = activeConversation();
    const color = text($('#wsHotProfileColor')?.value || state.hotProfile?.statusColor || 'gray');
    if (!current || !HOT_PROFILE_COLORS[color]) return;
    const context = captureContext(current.id);
    state.hotProfileBusy = true;
    render();
    try {
      const result = await api('/api/ws/hot-chat/profile/confirm', { method: 'POST', body: JSON.stringify({ conversationId: current.id, customerId: text(current.customerId), color, locked: true }) }, context);
      assertContext(context);
      state.hotProfile = result.profile || state.hotProfile;
      state.hotProfileError = '';
      state.hotProfileColorDraft = '';
      toast(`客户状态已标记为“${HOT_PROFILE_COLORS[color]}”`);
    } catch (error) {
      if (contextCurrent(context)) { state.hotProfileError = error.message || '客户状态保存失败'; toast(state.hotProfileError, 'x'); }
    } finally {
      if (contextCurrent(context)) { state.hotProfileBusy = false; render(); }
    }
  }
  async function createConversation() {
    if (state.busy.customer) return;
    const externalId = text($('#wsConversationExternalId')?.value || state.createExternalId);
    const title = text($('#wsConversationTitle')?.value || state.createTitle);
    if (!externalId) { toast('请输入 WS 会话标识；不读取平台账号或 Cookie。', 'x'); return; }
    if (isGroupMonitorAccount() || /@g\.us$/i.test(externalId)) { toast('本机会话仅支持普通账号的一对一聊天；群组请在群进出监测页面管理。', 'x'); return; }
    const context = captureContext();
    const operation = state.busy.customer = { ownsView: true, writing: false };
    render();
    try {
      const item = await api('/api/ws/conversations', { method: 'POST', body: JSON.stringify({ externalId, title, conversationType: 'direct', data: { source: 'user-local-manual', conversationType: 'direct' } }) }, context);
      if (!ownsCustomerOperation(operation, context)) return;
      const existing = state.conversations.find(row => String(row.id) === String(item.id));
      state.conversations = existing ? state.conversations.map(row => String(row.id) === String(item.id) ? item : row) : [item, ...state.conversations];
      state.createExternalId = '';
      state.createTitle = '';
      const selectedContext = { ...context, conversationId: String(item.id) };
      pendingVisibleSelection = null;
      state.mobilePanel = 'center';
      state.conversationSelectionManual = true;
      await loadConversationData(item.id, true, selectedContext);
      if (contextCurrent(selectedContext) && ownsWorkspace() && state.wsWorkspaceView === 'chat') toast(existing ? '已打开现有 WS 会话' : '已建立本机会话记录');
    } catch (error) {
      if (ownsCustomerOperation(operation, context)) { state.error = error.message; toast(error.message, 'x'); }
    } finally {
      if (state.busy.customer === operation) { state.busy.customer = false; render(); }
    }
  }

  function displayTime(value) {
    const source = String(value || '');
    return source ? source.slice(0, 16).replace('T', ' ') : '';
  }
  function renderConversationList() {
    const query = state.conversationQuery.trim().toLocaleLowerCase();
    const matches = state.conversations.filter(item => !query || `${item.title || ''} ${item.externalId || ''} ${item.lastMessageText || ''}`.toLocaleLowerCase().includes(query));
    const lastWindowStart = Math.max(0, Math.floor(Math.max(0, matches.length - 1) / CONVERSATION_RENDER_BATCH) * CONVERSATION_RENDER_BATCH);
    const windowStart = Math.min(lastWindowStart, Math.max(0, Number(state.conversationWindowStart) || 0));
    if (windowStart !== state.conversationWindowStart) state.conversationWindowStart = windowStart;
    const windowEnd = Math.min(matches.length, windowStart + CONVERSATION_RENDER_BATCH);
    const rows = matches.slice(windowStart, windowEnd).map(item => {
      const stamp = displayTime(item.lastMessageAt || item.updatedAt);
      const rawHistoryLoaded = item.data?.historyLoaded === true;
      const historyLoaded = rawHistoryLoaded && Number(item.data?.directionVersion || 0) >= 4;
      const historyCount = Number(item.data?.historyMessageCount || 0);
      const coverage = historyLoaded ? `完整聊天 ${historyCount || ''} 条` : (rawHistoryLoaded ? '待重采校验消息方向' : (item.data?.previewOnly ? '列表预览' : '已导入消息'));
      const selected = String(item.id) === String(state.currentConversationId);
      const kind = String(item.accountId) === String(state.activeAccountId) ? explicitConversationType(item) : 'unknown';
      const group = kind === 'group' || kind === 'vip_group';
      const name = text(item.title) === text(item.externalId) ? '' : item.title;
      const avatar = kind === 'direct' ? businessPages?.renderPersonAvatar?.({ name, size: 'list', selected }) : '';
      const glyph = avatar || `<span class="ws-session-glyph" ${group ? 'role="img" aria-label="群聊"' : 'aria-hidden="true"'}><svg class="zk-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true"><use href="#i-${group ? 'users-group' : 'message'}"/></svg></span>`;
      return `<button class="ws-session-row ${selected ? 'active' : ''}" data-ws-action="select-conversation" data-id="${esc(item.id)}">${glyph}<span class="ws-session-copy"><strong>${esc(item.title || item.externalId)}</strong><small>${esc(item.lastMessageText || '尚未导入聊天内容')}</small><time>${esc(stamp || '暂无消息时间')} · ${esc(coverage)}</time></span><span class="ws-session-side"><em>${esc(item.intentLevel || '待分析')}</em>${Number(item.unreadCount) > 0 ? `<b>${Math.min(99, Number(item.unreadCount))}</b>` : ''}</span></button>`;
    }).join('');
    if (rows) {
      const previous = windowStart > 0
        ? '<button class="btn small ws-session-page" data-ws-action="previous-conversations">上一页</button>'
        : '';
      const next = windowEnd < matches.length
        ? '<button class="btn small ws-session-page" data-ws-action="next-conversations">下一页</button>'
        : '';
      return `${rows}<div class="ws-session-pagination">${previous}<span>${windowStart + 1}–${windowEnd} / ${matches.length}</span>${next}</div>`;
    }
    return `<div class="ws-empty">${state.conversations.length ? '没有匹配的会话。' : '还没有本机会话。输入会话标识后建立记录，不会预置演示数据。'}</div>`;
  }
  function renderAccountList(accounts = state.accounts) {
    if (state.accountsLoading) return '<div class="ws-empty ws-loading">正在加载 WS 账号…</div>';
    if (!accounts.length) return '<div class="ws-empty">暂无 WS 账号。点击“添加账号”创建本机登录页。</div>';
    return accounts.map(account => {
      const active = String(account.id) === String(state.activeAccountId);
      const status = accountStatusLabel(account);
      const initial = esc(accountDisplayName(account).slice(0, 1).toUpperCase());
       const statusTitle = account?.lastSeen ? `上次状态：${account.lastKnownStatus || '未知'} · ${displayTime(account.lastSeen)}` : '';
       return `<div class="ws-account-entry"><button class="ws-account-row ${active ? 'active' : ''}" data-ws-action="switch-account" data-account-id="${esc(account.id)}" aria-current="${active ? 'true' : 'false'}" title="${esc(statusTitle)}">
        <span class="ws-account-avatar">${initial}</span><span class="ws-account-copy"><strong>${esc(accountDisplayName(account))}</strong><small>${esc(accountPurposeLabel(account))} · ${esc(account.id)}</small></span><span class="ws-account-status" data-status="${esc(status)}">${monitorWorkspace ? "" : "前台登录页："}${esc(status)}</span>
      </button><button type="button" class="btn small" data-ws-action="remove-login-page" data-account-id="${esc(account.id)}" aria-label="删除 ${esc(accountDisplayName(account))} 的登录页" ${state.accountBusy ? 'disabled' : ''}>删除登录页</button></div>`;
    }).join('');
  }
  function renderAccountForm() {
    if (!state.accountFormOpen) return '';
    return `<div class="ws-account-form" role="dialog" aria-label="添加 WS 账号">
      <label id="wsAccountDisplayNameLabel" for="wsAccountDisplayName">${monitorWorkspace ? "本机显示名称" : "助理姓名（用于客户档案）"}</label>
      <input id="wsAccountDisplayName" aria-labelledby="wsAccountDisplayNameLabel" maxlength="80" autocomplete="off" placeholder="${monitorWorkspace ? '例如：工作号' : '填写负责这个账号的助理姓名'}" value="${esc(state.accountFormName)}" ${monitorWorkspace ? '' : 'list="ordinaryAccountAssistants"'}>
      ${monitorWorkspace ? '' : assistantChoices('ordinaryAccountAssistants')}
      <label for="wsAccountPurpose">账号用途</label>
      <select id="wsAccountPurpose" disabled>
        <option value="${modulePurpose}">${esc(accountPurposeLabel({ purpose: modulePurpose }))}</option>
      </select>
      <div class="ws-account-form-actions">
        <button class="btn small primary" data-ws-action="submit-account" ${state.accountBusy ? 'disabled' : ''}>${state.accountBusy ? '创建中…' : '创建账号'}</button>
        <button class="btn small" data-ws-action="cancel-account" ${state.accountBusy ? 'disabled' : ''}>取消</button>
      </div>
      ${state.accountFormError ? `<p class="ws-account-form-error">${esc(state.accountFormError)}</p>` : ''}
    </div>`;
  }
  function messageDirectionPresentation(message = {}) {
    const data = message.data && typeof message.data === 'object' && !Array.isArray(message.data) ? message.data : {};
    const directionSource = text(data.directionSource);
    const nativeDirectionPending = data.source === 'ws-webview2'
      && (Number(data.directionVersion || 0) < 4 || VERIFIED_NATIVE_DIRECTION_SOURCE_MAP.get(directionSource) !== message.direction);
    if (nativeDirectionPending) return { label: '发言方向待核实', className: 'direction-pending' };
    return message.direction === 'send'
      ? { label: '我发送', className: 'send' }
      : { label: '客户发来', className: 'receive' };
  }
  function messageContentCleared(message) { return message?.data?.source === 'retention-cleared' || Boolean(message?.data?.retentionClearedAt); }
  function loadedMessageDirectionCounts(messages = state.messages) {
    const counts = { send: 0, receive: 0, pending: 0 };
    for (const message of Array.isArray(messages) ? messages : []) {
      if (messageContentCleared(message)) continue;
      const direction = messageDirectionPresentation(message).className;
      if (direction === 'send') counts.send += 1;
      else if (direction === 'receive') counts.receive += 1;
      else counts.pending += 1;
    }
    return counts;
  }
  function renderMessageRows() {
    if (!state.messages.length) return '<div class="ws-empty ws-message-empty">当前会话暂无已保存的消息。</div>';
    return state.messages.map(message => {
      if (messageContentCleared(message)) return `<article class="ws-message-row content-cleared" data-message-id="${esc(message.id)}"><p>正文与译文已由人工清理，消息标识保留。</p><time>${esc(displayTime(message.data.retentionClearedAt))}</time></article>`;
      const busy = state.translationBusy.has(translationBusyKey(message.id));
      const failed = message.translationStatus === 'failed' || Boolean(message.translationError);
      const showOriginal = state.settings.showOriginal || !message.translatedText || failed;
      const sentAt = core.messageSentAt?.(message) || '';
      const unknownCollectedTime = message.data?.source === 'ws-webview2' && !sentAt;
      const fallbackStamp = message.data?.timestamp || message.createdAt || '';
      const observedAt = message.observedAt || message.data?.observedAt || message.createdAt || '';
      const timeLabel = unknownCollectedTime ? '发送时间未识别' : displayTime(sentAt || fallbackStamp);
      const timeTitle = unknownCollectedTime && observedAt ? ` title="${esc(`采集于 ${displayTime(observedAt)}`)}"` : '';
      const direction = messageDirectionPresentation(message);
      return `<article class="ws-message-row ${direction.className} ${failed ? 'failed' : ''}" data-message-id="${esc(message.id)}"><div class="ws-message-meta"><span>${direction.label}</span><time${timeTitle}>${esc(timeLabel)}</time><button class="link-button" data-ws-action="translate-message" data-id="${esc(message.id)}" ${busy ? 'disabled' : ''}>${busy ? '翻译中…' : failed ? '重试翻译' : '手动翻译'}</button></div><div class="ws-message-original" ${showOriginal ? '' : 'hidden'}><small>原文</small><p>${esc(message.originalText)}</p></div>${message.translatedText ? `<div class="ws-message-translated"><small>译文 · ${esc(message.targetLanguage || state.settings.targetLanguage)}</small><p>${esc(message.translatedText)}</p></div>` : `<div class="ws-message-untranslated">${failed ? `翻译失败：${esc(message.translationError || '服务暂不可用')}，原文已安全保存。` : '尚无译文；可点击“手动翻译”。'}</div>`}</article>`;
    }).join('');
  }
  function renderAnalysis() {
    const analysis = state.analysis;
    if (!analysis) return '<div class="ws-empty">' + esc(state.analysisEligibility?.reason || (state.analysisEligibility?.eligible ? '客户已关联，可分析已采集的私聊。' : '请选择要查看分析的私聊。')) + '</div>';
    if (analysis.error) return `<div class="ws-empty"><strong>上次分析未成功</strong><p class="ws-error-line">${esc(analysis.error)}</p><p>原始聊天仍保留；完整采集完成后会自动重试，也可点击“重新分析当前聊天”。</p></div>`;
    if (state.customerQaWorkspace && analysis.extractionMethod === 'local-explicit-v1') {
      const fields = { occupation:'职业', city:'所在城市', age:'年龄', investment_years:'投资年限' };
      const evidence = Object.entries(analysis.profileFacts || {}).filter(([key]) => Object.hasOwn(fields, key))
        .map(([key, fact]) => `<div><dt>${fields[key]}</dt><dd>${esc(fact.value)}<p>原文「${esc(fact.evidence)}」</p></dd></div>`).join('');
      return `<div class="ws-analysis-result"><dl class="ws-fact-grid">${evidence}</dl>${state.crmSyncStatus ? `<p role="status">${esc(state.crmSyncStatus)}</p>` : ''}${evidence && state.analysisMeta?.id ? `<button type="button" class="btn small" data-ws-action="approve-analysis-crm" ${state.aiBusy ? 'disabled' : ''}>审核并补入客户档案</button>` : ''}</div>`;
    }
    const dialogLabels = {preferred_name:'称呼',age:'年龄',gender:'性别',occupation:'职业',city:'所在城市',work_context:'工作情况',
      is_investor:'是否为股民',investment_years:'投资年限',holdings:'持仓',investment_habits:'投资习惯',
      investment_preferences:'投资偏好',family_context:'家庭情况',life_interests:'兴趣',future_plans:'未来计划'};
    const applied = new Set(Array.isArray(analysis.autoFiledFields) ? analysis.autoFiledFields : []);
    const autoSummary = applied.size ? '<p role="status">已自动补入客户中心：'+[...applied].map(key=>esc(dialogLabels[key] || (key==='investor'?'是否为股民':key))).join('、')+'</p>' : '';
    const dialogRows = (Array.isArray(analysis.dialogReview) ? analysis.dialogReview : []).filter(item=>item?.fact && Object.hasOwn(dialogLabels,item.field) && !applied.has(item.field)).map(({field,fact}) =>
      `<div><dt>${esc(dialogLabels[field] || field)}</dt><dd>${esc(Array.isArray(fact.value)?fact.value.join('、'):fact.value)}<p>助理：${esc(fact.questionEvidence)}</p><p>客户：${esc(fact.evidence)}</p></dd></div>`).join('');
    const dialogReview = dialogRows ? `<h4>待核对的问答资料</h4><dl class="ws-fact-grid">${dialogRows}</dl>` : '';
    const tags = (analysis.tags || []).map(tag => `<span class="ws-tag">${esc(tag)}</span>`).join('');
    const needs = (analysis.needs || []).map(item => `<li>${esc(item)}</li>`).join('');
    const analyzedAt = displayTime(state.analysisMeta?.createdAt);
    const strategy = analysis.followupStrategy && typeof analysis.followupStrategy === 'object' ? analysis.followupStrategy : {};
    const talkingPoints = (strategy.talkingPoints || []).map(item => `<li>${esc(item)}</li>`).join('');
    const avoidTopics = (strategy.avoidTopics || []).map(item => `<li>${esc(item)}</li>`).join('');
    const reanalyzeWhen = (strategy.reanalyzeWhen || []).map(item => `<li>${esc(item)}</li>`).join('');
    const priorityScore = Math.max(0, Math.min(100, Number(strategy.priorityScore) || 0));
    const followupStrategy = strategy.shouldFollowUp === false ? '' : `<div class="ws-analysis-section ws-followup-strategy"><strong>智能跟进方案 · 综合优先级 ${priorityScore}/100</strong><p><b>资金实力：</b>${Number(strategy.qualificationScore || 0)}/100${strategy.qualificationReason ? ` · ${esc(strategy.qualificationReason)}` : ''}</p><p><b>聊天粘度：</b>${Number(strategy.engagementScore || 0)}/100${strategy.engagementReason ? ` · ${esc(strategy.engagementReason)}` : ''}</p>${strategy.scoreReason ? `<p><b>评分依据：</b>${esc(strategy.scoreReason)}</p>` : ''}${strategy.reason ? `<p>${esc(strategy.reason)}</p>` : ''}${strategy.objective ? `<p><b>本次目标：</b>${esc(strategy.objective)}</p>` : ''}${strategy.bestTime ? `<p><b>建议时间：</b>${esc(strategy.bestTime)}</p>` : ''}${strategy.opener ? `<p><b>建议开场：</b>${esc(strategy.opener)}</p>` : ''}${talkingPoints ? `<b>话题推进</b><ol>${talkingPoints}</ol>` : ''}${avoidTopics ? `<b>避免事项</b><ul>${avoidTopics}</ul>` : ''}${reanalyzeWhen ? `<b>重新分析条件</b><ul>${reanalyzeWhen}</ul>` : ''}<small>评分由 AI 根据本次分析覆盖原文中的资金实力与互动粘度生成；AI 不会自动发送消息。</small></div>`;
    const coverage = analysis.transcriptInfo?.historyComplete
       ? (analysis.transcriptInfo?.truncated
         ? `完整历史已保存 ${Number(analysis.transcriptInfo.historyTotal || analysis.transcriptInfo.total || 0)} 条，AI 分析覆盖 ${Number(analysis.transcriptInfo.included || 0)} 条（历史过长，已分段截取）`
         : `完整历史 ${Number(analysis.transcriptInfo.historyTotal || analysis.transcriptInfo.total || 0)} 条`)
       : `已分析 ${Number(analysis.transcriptInfo?.included || 0)} 条${analysis.transcriptInfo?.truncated ? '（历史过长，已分段截取）' : ''}`;
    return `<div class="ws-analysis-result">${autoSummary}${dialogReview}<div class="ws-ai-summary"><strong>${esc(analysis.summary || '暂无摘要')}</strong><span class="ws-confidence ${analysis.lowConfidence ? 'low' : ''}">${analysis.lowConfidence ? 'AI 置信度较低，结果等待人工确认。' : `置信度 ${Math.round((Number(analysis.confidence) || 0) * 100)}%`}</span><small>分析覆盖：${esc(coverage)}</small>${analyzedAt ? `<small>分析于 ${esc(analyzedAt)}</small>` : ''}${state.crmSyncStatus ? `<small class="ws-crm-sync-status">知客联动：${esc(state.crmSyncStatus)}</small>` : ''}</div><dl class="ws-fact-grid"><div><dt>意向</dt><dd>${esc(analysis.intent || '未识别')} ${analysis.intentScore == null ? '' : `· ${esc(analysis.intentScore)}`}</dd></div><div><dt>情绪</dt><dd>${esc(analysis.emotion || '未识别')}</dd></div><div><dt>语言</dt><dd>${esc(analysis.language || '未识别')}</dd></div><div><dt>紧急程度</dt><dd>${esc(analysis.urgency || '未识别')}</dd></div><div><dt>客户阶段</dt><dd>${esc(analysis.customerStage || '未识别')}</dd></div><div><dt>国家/地区</dt><dd>${esc(analysis.contact?.country || analysis.country || '未提取')}</dd></div><div><dt>产品兴趣</dt><dd>${esc(Array.isArray(analysis.productInterest) ? analysis.productInterest.join('、') : analysis.productInterest || '未提取')}</dd></div><div><dt>预算</dt><dd>${esc(analysis.budget || '未提取')}</dd></div></dl>${needs ? `<div class="ws-analysis-section"><strong>需求</strong><ul>${needs}</ul></div>` : ''}${tags ? `<div class="ws-analysis-section"><strong>标签建议</strong><div class="ws-tag-list">${tags}</div></div>` : ''}${followupStrategy}<div class="ws-analysis-section"><strong>下一步</strong><p>${esc(analysis.nextStep || '请人工确认下一步沟通')}</p><p class="ws-muted">${esc(strategy.bestTime || analysis.followupTime || '')}</p></div>${analysis.replySuggestion ? `<div class="ws-analysis-section ws-ai-reply"><strong>AI 回复建议</strong><p>${esc(analysis.replySuggestion)}</p><button class="btn small" data-ws-action="use-ai-reply">采用到回复框</button></div>` : ''}${state.analysisMeta?.id && !analysis.lowConfidence && !analysis.error ? `<button type="button" class="btn small" data-ws-action="approve-analysis-crm" ${state.aiBusy ? 'disabled' : ''}>审核通过并应用到客户档案</button>` : ''}${analysis.error ? `<p class="ws-error-line">${esc(analysis.error)}</p>` : ''}</div>`;
  }
  function languageOptions(selected, includeAuto = false) {
    const values = [includeAuto ? '自动识别' : '', '中文', 'English', 'हिन्दी', 'العربية', 'Español', 'Português', 'Français', 'Deutsch', 'Русский'].filter(Boolean);
    if (selected && !values.includes(selected)) values.push(selected);
    return values.map(value => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(value)}</option>`).join('');
  }
  function translationModeValue() {
    if (!state.settings.enabled) return 'off';
    if (state.settings.receive && state.settings.send) return 'both';
    if (state.settings.receive) return 'receive';
    if (state.settings.send) return 'send';
    return 'manual';
  }
  function syncWorkbenchAttributes(current, next, preserveScrollAttributes = false) {
    if (!current || !next) return;
    for (const attribute of [...current.attributes]) {
      if (preserveScrollAttributes && (attribute.name.startsWith('data-scroll-') || attribute.name === 'tabindex')) continue;
      if (!next.hasAttribute(attribute.name)) current.removeAttribute(attribute.name);
    }
    for (const attribute of [...next.attributes]) {
      if (preserveScrollAttributes && (attribute.name.startsWith('data-scroll-') || attribute.name === 'tabindex')) continue;
      if (current.getAttribute(attribute.name) !== attribute.value) current.setAttribute(attribute.name, attribute.value);
    }
  }
  function workbenchChildKey(node, occurrence = 0) {
    if (node.id) return `id:${node.id}`;
    const section = node.dataset?.assistSection;
    if (section) return `assist:${section}:${occurrence}`;
    const className = [...(node.classList || [])].find(value => String(value).startsWith('ws-')) || node.tagName;
    return `class:${className || ''}:${occurrence}`;
  }
  function reconcileWorkbenchChildren(current, next, preservedIds = new Set(), preserveScrollAttributes = false) {
    if (!current || !next) return;
    const currentChildren = [...current.children];
    const used = new Set();
    const occurrences = new Map();
    const nextChildren = [...next.children];
    const keyFor = child => {
      if (child.id) return `id:${child.id}`;
      const base = child.dataset?.assistSection ? `assist:${child.dataset.assistSection}` : `class:${[...(child.classList || [])].find(value => String(value).startsWith('ws-')) || child.tagName}`;
      const occurrence = occurrences.get(base) || 0;
      occurrences.set(base, occurrence + 1);
      return `${base}:${occurrence}`;
    };
    const desired = nextChildren.map(child => ({ child, key: keyFor(child) }));
    for (const { child, key } of desired) {
      const existing = currentChildren.find(candidate => !used.has(candidate) && workbenchChildKey(candidate, Number(key.split(':').at(-1)) || 0) === key);
      if (existing) {
        used.add(existing);
        if (preservedIds.has(existing.id)) {
          syncWorkbenchAttributes(existing, child, preserveScrollAttributes);
        } else {
          existing.replaceWith(child.cloneNode(true));
        }
      } else {
        current.appendChild(child.cloneNode(true));
      }
    }
    for (const child of currentChildren) if (!used.has(child) && !preservedIds.has(child.id)) child.remove();
  }
  function patchWorkbenchCenter(current, next, preservedBrowserHost) {
    if (!current || !next) return;
    syncWorkbenchAttributes(current, next);
    const oldHost = current.querySelector('#wsBrowserHost');
    const nextHost = next.querySelector('#wsBrowserHost');
    reconcileWorkbenchChildren(current, next, new Set(['wsBrowserHost']));
    if (oldHost && !current.contains(oldHost)) current.appendChild(oldHost);
    if (!oldHost && nextHost) current.querySelector('#wsBrowserHost')?.replaceWith(nextHost.cloneNode(true));
    // The native host is intentionally never replaced or moved. It remains at
    // the same DOM anchor while the toolbar/capture/message siblings update.
    if (preservedBrowserHost && oldHost && preservedBrowserHost !== oldHost) preservedBrowserHost.replaceWith(oldHost);
  }
  function patchWorkbenchAssist(current, next) {
    if (!current || !next) return;
    syncWorkbenchAttributes(current, next, true);
    // Keep the drawer and its scroll body mounted while replacing only the
    // header controls, tabs and cards. This avoids a scroll-top jump on every
    // background AI/collection tick and keeps the native WebView untouched.
    const currentDrawer = current.querySelector('#wsAssistDrawer');
    const nextDrawer = next.querySelector('#wsAssistDrawer');
    if (currentDrawer && nextDrawer) {
      syncWorkbenchAttributes(currentDrawer, nextDrawer, true);
      const currentHeader = currentDrawer.querySelector('.ws-assist-drawer-header');
      const nextHeader = nextDrawer.querySelector('.ws-assist-drawer-header');
      if (currentHeader && nextHeader) {
        // Keep the live header mounted. Replacing it during a background
        // collection tick disconnects the resize handle and drops keyboard
        // focus while the operator is using the drawer.
        syncWorkbenchAttributes(currentHeader, nextHeader, true);
        const currentTitle = currentHeader.querySelector('#wsAssistDrawerTitle');
        const nextTitle = nextHeader.querySelector('#wsAssistDrawerTitle');
        const currentSubtitle = currentHeader.querySelector('.ws-assist-drawer-title span');
        const nextSubtitle = nextHeader.querySelector('.ws-assist-drawer-title span');
        if (currentTitle && nextTitle && currentTitle.textContent !== nextTitle.textContent) currentTitle.textContent = nextTitle.textContent;
        if (currentSubtitle && nextSubtitle && currentSubtitle.textContent !== nextSubtitle.textContent) currentSubtitle.textContent = nextSubtitle.textContent;
      }
      const currentTabs = currentDrawer.querySelector('.ws-assist-tabs');
      const nextTabs = nextDrawer.querySelector('.ws-assist-tabs');
      if (currentTabs && nextTabs) {
        syncWorkbenchAttributes(currentTabs, nextTabs, true);
        const currentTabNodes = [...currentTabs.children];
        const nextTabNodes = [...nextTabs.children];
        nextTabNodes.forEach((nextTab, index) => {
          const currentTab = currentTabNodes[index];
          if (!currentTab) return;
          syncWorkbenchAttributes(currentTab, nextTab, true);
          if (currentTab.textContent !== nextTab.textContent) currentTab.textContent = nextTab.textContent;
        });
        for (const currentTab of currentTabNodes.slice(nextTabNodes.length)) currentTab.remove();
        for (const nextTab of nextTabNodes.slice(currentTabNodes.length)) currentTabs.appendChild(nextTab.cloneNode(true));
      }
      const currentBody = currentDrawer.querySelector('#wsAssistDrawerBody');
      const nextBody = nextDrawer.querySelector('#wsAssistDrawerBody');
      if (currentBody && nextBody) {
        const activeElement = document.activeElement;
        const activeBodyId = activeElement && currentBody.contains(activeElement) ? String(activeElement.id || '') : '';
        const activeSelection = activeBodyId && typeof activeElement.selectionStart === 'number'
          ? { start: activeElement.selectionStart, end: activeElement.selectionEnd } : null;
        syncWorkbenchAttributes(currentBody, nextBody, true);
        reconcileWorkbenchChildren(currentBody, nextBody, new Set(), true);
        if (activeBodyId) {
          const restored = document.getElementById(activeBodyId);
          if (restored && currentBody.contains(restored)) {
            restored.focus?.({ preventScroll: true });
            if (activeSelection && typeof restored.setSelectionRange === 'function') {
              try { restored.setSelectionRange(activeSelection.start, activeSelection.end); } catch {}
            }
          }
        }
      }
    }
    reconcileWorkbenchChildren(current, next, new Set(['wsAssistDrawer']), true);
  }
  function mountWsWorkbenchShell(target, markup) {
    // The desktop WebView always exposes template elements. Minimal contract
    // harnesses may provide only innerHTML; retain that compatibility path
    // without affecting the production incremental mount.
    if (typeof document.createElement !== 'function') {
      target.innerHTML = markup;
      return;
    }
    const template = document.createElement('template');
    template.innerHTML = String(markup || '').trim();
    const nextShell = template.content.firstElementChild;
    const nextPage = nextShell?.querySelector('.ws-workbench-page');
    const currentShell = target.querySelector('.ws-workbench-shell');
    const currentPage = target.querySelector('.ws-workbench-page');
    if (!nextPage || !currentPage || !currentShell) {
      target.innerHTML = markup;
      return;
    }
    syncWorkbenchAttributes(currentShell, nextShell);
    const currentNav = currentShell.querySelector('.ws-workspace-nav');
    const nextNav = nextShell.querySelector('.ws-workspace-nav');
    if (currentNav && nextNav) {
      const currentList = currentNav.querySelector('.ws-workspace-nav-list');
      const nextList = nextNav.querySelector('.ws-workspace-nav-list');
      if (currentList && nextList && currentList.innerHTML === nextList.innerHTML
          && currentNav.getAttribute('aria-label') === nextNav.getAttribute('aria-label')) {
        // Status and account replies may render between a button press and its click.
        // Keep the unchanged list attached so pointer, keyboard and UIA still own it.
        syncWorkbenchAttributes(currentNav, nextNav);
        for (const selector of ['.ws-workspace-nav-heading', '.ws-workspace-nav-foot']) {
          const current = currentNav.querySelector(selector);
          const next = nextNav.querySelector(selector);
          if (current && next && !current.isEqualNode(next)) current.replaceWith(next.cloneNode(true));
        }
      } else currentNav.replaceWith(nextNav.cloneNode(true));
    }
    syncWorkbenchAttributes(currentPage, nextPage);
    const nextLayout = nextPage.querySelector('.ws-layout');
    const currentLayout = currentPage.querySelector('.ws-layout');
    if (!nextLayout || !currentLayout) {
      target.innerHTML = markup;
      return;
    }
    syncWorkbenchAttributes(currentLayout, nextLayout);
    const currentSessions = currentLayout.querySelector('#wsSessionsPanel');
    const nextSessions = nextLayout.querySelector('#wsSessionsPanel');
    if (currentSessions && nextSessions) currentSessions.replaceWith(nextSessions.cloneNode(true));
    const currentCenter = currentLayout.querySelector('.ws-center-panel');
    const nextCenter = nextLayout.querySelector('.ws-center-panel');
    const currentHost = currentCenter?.querySelector('#wsBrowserHost');
    if (currentCenter && nextCenter) patchWorkbenchCenter(currentCenter, nextCenter, currentHost);
    const currentAssist = currentLayout.querySelector('#wsAssistPanel');
    const nextAssist = nextLayout.querySelector('#wsAssistPanel');
    if (currentAssist && nextAssist) patchWorkbenchAssist(currentAssist, nextAssist);
    // Update direct page chrome around the preserved layout without replacing
    // the layout itself. This keeps the native WebView anchor mounted.
    const pageChildren = [...currentPage.children];
    const desiredChildren = [...nextPage.children];
    const currentLayoutAfter = currentPage.querySelector('.ws-layout');
    const desiredKeys = new Set(desiredChildren.filter(child => child !== nextLayout).map((child, index) => workbenchChildKey(child, index)));
    for (const desired of desiredChildren) {
      if (desired === nextLayout) continue;
      const key = workbenchChildKey(desired, desiredChildren.indexOf(desired));
      const existing = pageChildren.find(child => child !== currentLayoutAfter && workbenchChildKey(child, desiredChildren.indexOf(desired)) === key);
      if (existing) existing.replaceWith(desired.cloneNode(true));
      else currentPage.insertBefore(desired.cloneNode(true), currentLayoutAfter || null);
    }
    for (const child of pageChildren) {
      if (child === currentLayoutAfter) continue;
      const key = workbenchChildKey(child, pageChildren.indexOf(child));
      if (!desiredKeys.has(key)) child.remove();
    }
  }
  function patchGroupAliasEditor(target, markup, oldDetail) {
    const editor = oldDetail?.querySelector('.ws-group-alias-control');
    if (!editor) return false;
    const template = document.createElement('template');
    template.innerHTML = markup;
    const nextDetail = template.content.querySelector('[data-ws-detail-group]');
    const nextEditor = nextDetail?.querySelector('.ws-group-alias-control');
    if (!nextEditor || nextDetail.dataset.wsDetailGroup !== oldDetail.dataset.wsDetailGroup) return false;

    const branches = [];
    let currentChild = editor;
    let nextChild = nextEditor;
    while (currentChild.parentElement !== target) {
      const current = currentChild.parentElement;
      const next = nextChild.parentElement;
      if (!current || !next || current.tagName !== next.tagName) return false;
      branches.push({ current, next, currentChild, nextChild });
      currentChild = current;
      nextChild = next;
    }
    if (nextChild.parentElement || target.childElementCount !== 1 || template.content.childElementCount !== 1) return false;

    // Keep the editor mounted so an unrelated reply cannot discard its focus,
    // selection or input between the browser's focus and typing events.
    const input = editor.querySelector('[data-ws-group-alias]');
    const nextInput = nextEditor.querySelector('[data-ws-group-alias]');
    syncWorkbenchAttributes(input, nextInput);
    if (input.value !== nextInput.value) input.value = nextInput.value;
    syncWorkbenchAttributes(editor.querySelector('button'), nextEditor.querySelector('button'));
    for (const branch of branches) {
      syncWorkbenchAttributes(branch.current, branch.next);
      for (const child of [...branch.current.childNodes]) if (child !== branch.currentChild) child.remove();
      let before = branch.currentChild;
      for (const child of [...branch.next.childNodes]) {
        if (child === branch.nextChild) before = null;
        else branch.current.insertBefore(child, before);
      }
    }
    return true;
  }
  function render(options = {}) {
    groupReading?.discardStale();
    const host = getHost();
    if (!host || !state.active || host.state.view !== workspaceRoute) return;
    if (groupAliasPress?.owns()) {
      // A collector update can redraw the directory while the save button is pressed.
      if (!groupAliasPress.pendingRender || !options.skipNativeResize) groupAliasPress.pendingRender = options;
      return;
    }
    if (groupAliasPress) cancelGroupAliasPress();
    const target = $('#viewContainer');
    if (!target) return;
    const previousModule = $('.ws-workbench-page')?.dataset.wsModule;
    if (previousModule === modulePurpose) captureWorkspaceNavScroll();
    const previousWorkspacePage = $('[data-ws-workspace-page]');
    if (previousWorkspacePage?.closest('.ws-workbench-page')?.dataset.wsModule === modulePurpose) wsWorkspacePageState(previousWorkspacePage.dataset.wsWorkspacePage, previousWorkspacePage.dataset.wsAccountId).scrollTop = Number(previousWorkspacePage.scrollTop || 0);
    if (monitorWorkspace) {
      const oldLoginHost = previousModule === modulePurpose ? $('[data-ws-monitor-browser]') : null;
      const view = state.wsWorkspaceView;
      const oldFileInput = previousWorkspacePage?.dataset.wsWorkspacePage === view ? $('#wsGroupExclusionFile') : null;
      const oldGroupDetail = view === 'groups' && previousModule === modulePurpose
        && previousWorkspacePage?.dataset.wsWorkspacePage === view && previousWorkspacePage.dataset.wsAccountId === state.activeAccountId
        ? previousWorkspacePage.querySelector('[data-ws-detail-group]') : null;
      const groupDetailScroll = oldGroupDetail?.scrollTop || 0;
      const keepStructureOpen = previousWorkspacePage?.dataset.wsWorkspacePage === view
        && previousWorkspacePage.dataset.wsAccountId === state.activeAccountId
        && $('[data-ws-group-row-structure] details')?.open;
      const markup = `<div class="ws-workbench-shell ${state.wsWorkspaceNavCollapsed ? 'ws-nav-collapsed' : ''}">${renderWsWorkspaceNav()}<div class="ws-workbench-page workspace-${esc(view)}" data-ws-account-id="${esc(state.activeAccountId)}" data-ws-module="${modulePurpose}" data-ws-workspace-route="${workspaceRoute}">${renderWsWorkspacePage(view)}</div></div>`;
      if (!patchGroupAliasEditor(target, markup, oldGroupDetail)) target.innerHTML = markup;
      if (oldLoginHost) $('[data-ws-monitor-browser]')?.replaceWith(oldLoginHost);
      if (oldFileInput) $('#wsGroupExclusionFile')?.replaceWith(oldFileInput);
      const structure = keepStructureOpen && $('[data-ws-group-row-structure] details');
      if (structure) structure.open = true;
      restoreWorkspaceNavScroll();
      const page = $('[data-ws-workspace-page]');
      const groupDetail = oldGroupDetail ? page?.querySelector('[data-ws-detail-group]') : null;
      if (groupDetail && groupDetail.dataset.wsDetailGroup === oldGroupDetail.dataset.wsDetailGroup) groupDetail.scrollTop = groupDetailScroll;
      if (page) page.scrollTop = wsWorkspacePageState().scrollTop;
      if (!options.skipNativeResize) queueResizeWsView();
      return;
    }
    // Keep the native WebView host node alive while the surrounding shell is
    // refreshed.  Collection polling and AI queue updates can redraw this
    // page frequently; replacing #wsBrowserHost on every redraw makes the
    // native overlay detach/re-attach and produces a visible jump or flicker
    // in the WhatsApp surface.  The host is reinserted into the new shell
    // immediately after the markup is replaced, so the business state still
    // renders normally while the native session keeps its anchor node.
    const preservedBrowserHost = $('#wsBrowserHost');
    // Keep the right assistant drawer alive across shell redraws. Its body is
    // the only assistant scroll owner; replacing that node makes the browser
    // briefly create a new scroll box at top before the old position can be
    // restored. We still patch its children below so counters and AI results
    // are rendered from current state without touching the native WebView.
    const preservedAssistPanel = previousModule === modulePurpose ? $('#wsAssistPanel') : null;
    const preservedAssistBody = $('#wsAssistDrawerBody');
    const preservedAssistScrollTop = Number(preservedAssistBody?.scrollTop || 0);
    const preservedAssistScrollLeft = Number(preservedAssistBody?.scrollLeft || 0);
    rendering = true;
    const current = activeConversation();
    const draft = currentDraft();
    const captureRows = core.parseVisibleChat(draft.captureText, state.captureDirection, draft.captureSenderDirections);
    const errorBanner = renderWsErrorBanner();
    const loadingBanner = state.loading ? '<div class="ws-loading-banner">正在读取本机会话数据…</div>' : '';
    const matchHtml = state.analysisEligibility?.reason ? `<p class="ws-muted">${esc(state.analysisEligibility.reason)}</p>` : '';
    const replyHistory = state.replies.slice(0, 5).map(item => `<li><span>${esc((item.translatedText || item.originalText || '').slice(0, 80))}</span><time>${esc(displayTime(item.createdAt))}</time></li>`).join('');
    const failedTranslations = state.messages.filter(item => !messageContentCleared(item) && (item.translationStatus === 'failed' || item.translationError)).length;
    const loadedDirections = loadedMessageDirectionCounts();
    const statusDetail = workspaceConnectionLabel() || state.wsDetail || (state.wsStatus === '已连接' ? '已通过页面结构确认 WS 主界面；未读取 Cookie 或消息正文。' : '请在中栏自行完成扫码或登录。');
    const collectionRun = state.collectionRun;
    const fullHistoryCount = state.conversations.filter(item => item.data?.historyLoaded === true && Number(item.data?.directionVersion || 0) >= 4 && Boolean(fullHistorySourceFingerprint(item))).length;
    const { label: runtimeStatus, tone: runtimeTone } = wsBackgroundStatus();
    const foregroundStatus = workspaceConnectionLabel() || state.wsStatus;
    const loginFocus = state.wsStatus !== '已连接' && state.captureCollapsed && !state.loginLayoutExpanded;
    const runtimeOverview = `<div class="ws-runtime-strip" aria-label="WS 后台运行概览">
      <span class="ws-runtime-primary" data-tone="${runtimeTone}"><i></i><b>${runtimeStatus}</b></span>
      <span><small>列表</small><b>${Number(collectionRun?.discovered || state.conversations.length || 0).toLocaleString()}</b></span>
      <span><small>完整历史</small><b>${fullHistoryCount.toLocaleString()}</b></span>
      <span><small>待分析</small><b>${Number(state.aiQueueStats.queued || 0).toLocaleString()}</b></span>
      <span><small>死信</small><b>${Number(state.aiQueueStats.deadLetter || 0).toLocaleString()}</b></span>
      <span><small>跳过未读</small><b>${Number(collectionRun?.skipped || state.readHistorySkipped.length || 0).toLocaleString()}</b></span>
      <div class="ws-runtime-actions"><button type="button" data-ws-action="open-home">今日工作台</button><button type="button" data-ws-action="open-tasks">任务中心</button></div>
    </div>`;
    const assistPanelClosed = !state.assistDrawerOpen;
    const markup = `
      <div class="ws-workbench-shell ${state.wsWorkspaceNavCollapsed ? 'ws-nav-collapsed' : ''}">
        ${renderWsWorkspaceNav()}
      <div class="ws-workbench-page workspace-${WS_WORKSPACE_VIEW_IDS.has(state.wsWorkspaceView) ? state.wsWorkspaceView : 'overview'} ${loginFocus ? 'is-login-focus' : ''} ${state.manualToolsVisible ? 'ws-local-tools-open' : ''}" data-ws-account-id="${esc(state.activeAccountId)}" data-ws-module="${modulePurpose}" data-ws-workspace-route="${workspaceRoute}">
        ${renderWsWorkspacePage(state.wsWorkspaceView)}
        ${state.wsWorkspaceView === 'collection' ? '' : `<div class="page-heading ws-page-heading">
          <div><h1 class="page-title">前台聊天</h1>${state.s5QaOffline ? '<p class="page-subtitle">查看本机聊天记录与手工导入。</p>' : '<p class="page-subtitle" title="登录资料由各自的 WebView2 会话保存，不复制账号认证数据" aria-label="内嵌 WhatsApp Web；前台聊天可用；后台采集使用独立扫码会话；登录资料由各自的 WebView2 会话保存，不复制账号认证数据">内嵌 WhatsApp Web · 登录后选择账号开始聊天</p>'}</div>
          <div class="heading-actions">
            ${!state.s5QaOffline && foregroundStatus !== '已连接' ? `<button type="button" class="btn primary" data-ws-action="open" ${state.busy.connection ? 'disabled' : ''}>登录聊天</button>` : ''}
            <span id="wsStatusBadge" class="ws-status-badge" data-status="${esc(foregroundStatus)}">${esc(foregroundStatus)}</span>
            ${renderTopOrdinaryAccount()}
            <label class="ws-top-switch"><input id="wsTopTranslateEnabled" type="checkbox" ${state.settings.enabled ? 'checked' : ''}>翻译</label>
            <select id="wsTopTranslationMode" title="翻译模式">
              <option value="both" ${translationModeValue() === 'both' ? 'selected' : ''}>双向翻译</option>
              <option value="receive" ${translationModeValue() === 'receive' ? 'selected' : ''}>只翻译接收</option>
              <option value="send" ${translationModeValue() === 'send' ? 'selected' : ''}>只翻译发送</option>
              <option value="manual" ${translationModeValue() === 'manual' ? 'selected' : ''}>仅手动</option>
              <option value="off" ${translationModeValue() === 'off' ? 'selected' : ''}>全部关闭</option>
            </select>
            <button class="btn small ws-heading-collapse ws-chat-advanced" data-ws-action="toggle-left" aria-expanded="${state.leftCollapsed ? 'false' : 'true'}" aria-controls="wsSessionsPanel">${state.leftCollapsed ? '显示会话' : '隐藏会话'}</button>
            <button class="btn small ws-heading-collapse" data-ws-action="toggle-right" aria-expanded="${state.assistDrawerOpen ? 'true' : 'false'}" aria-controls="wsAssistPanel">${state.assistDrawerOpen ? '收起CRM' : '展开CRM'}</button>
          </div>
        </div>
        ${state.wsWorkspaceView === 'chat' ? renderWorkspaceConnectionNotice() : ''}${errorBanner}${loadingBanner}
        ${renderWsCockpit()}
        <div class="ws-mobile-tabs">
          <button data-ws-action="mobile-left" class="${state.mobilePanel === 'left' ? 'active' : ''}">会话</button>
          <button data-ws-action="mobile-center" class="${state.mobilePanel === 'center' ? 'active' : ''}">聊天</button>
          <button data-ws-action="mobile-right" class="${state.mobilePanel === 'right' ? 'active' : ''}">翻译与 AI</button>
        </div>
        <div class="ws-layout ${state.leftCollapsed ? 'left-collapsed' : ''} ${assistPanelClosed ? 'right-collapsed assist-closed' : 'assist-open'} mobile-${state.mobilePanel}" style="--ws-assist-column-width:${assistDrawerColumnWidth()}px;--ws-assist-drawer-width:${state.assistDrawerWidth}px;--ws-assist-drawer-offset-x:${state.assistDrawerOffset.x}px;--ws-assist-drawer-offset-y:${state.assistDrawerOffset.y}px">
          <aside id="wsSessionsPanel" class="ws-sessions-panel" aria-label="WS 账号与会话">
            <button class="ws-sidebar-collapse ws-sidebar-collapse-left" data-ws-action="toggle-left" aria-expanded="${state.leftCollapsed ? 'false' : 'true'}" aria-controls="wsSessionsPanel" title="${state.leftCollapsed ? '展开会话栏' : '收起会话栏'}"><span aria-hidden="true">${state.leftCollapsed ? '›' : '‹'}</span><b>${state.leftCollapsed ? '会话' : '收起'}</b></button>
            <div class="ws-panel-heading"><div><strong>WS 账号</strong><span>${state.accounts.length} 个本机隔离会话</span></div><button class="btn small" data-ws-action="create-account" ${state.accountBusy ? 'disabled' : ''}>＋ 添加账号</button></div>
            ${state.wsWorkspaceView === 'chat' ? renderAccountForm() : ''}<div class="ws-account-list">${renderAccountList(monitorWorkspace ? state.accounts : foregroundAccounts())}</div>
            <div class="ws-panel-heading ws-conversation-heading"><div><strong>会话</strong><span>${state.conversations.length} 个本地记录 · ${esc(accountDisplayName(activeAccount()))}</span></div><button class="icon-button" data-ws-action="new-conversation" title="建立会话">＋</button></div>
            <input id="wsConversationSearch" class="ws-search-input" placeholder="搜索客户、标识或消息" value="${esc(state.conversationQuery)}">
            <div class="ws-create-session">
              <input id="wsConversationExternalId" placeholder="会话标识（由你输入）" maxlength="160" value="${esc(state.createExternalId)}">
              <input id="wsConversationTitle" placeholder="客户名称（可选）" maxlength="80" value="${esc(state.createTitle)}">
              <button class="btn small primary" data-ws-action="create-conversation" ${state.busy.customer ? 'disabled' : ''}>${state.busy.customer ? '正在建立…' : '建立本机会话'}</button>
            </div>
            <div class="ws-session-list">${renderConversationList()}</div>
          </aside>
          <section id="wsCenterPanel" class="ws-center-panel ${state.messageCollapsed ? 'messages-collapsed' : ''} ${state.localPanelsCollapsed ? 'local-panels-collapsed' : ''}">
            <div class="ws-login-toolbar ws-command-rail">
              <div class="ws-login-summary"><strong>${esc(accountDisplayName(activeAccount()) || 'WS 登录入口')}</strong><span id="wsStatusDetail" class="ws-login-status" title="${esc(statusDetail)}">${esc(statusDetail)}</span></div>
              ${state.wsWorkspaceView === 'chat' ? '' : runtimeOverview}
              <div class="ws-toolbar-actions">
                <button class="btn small primary ws-toolbar-open" data-ws-action="open" ${state.s5QaOffline || state.busy.connection ? 'disabled' : ''}>${state.wsStatus === '已连接' ? '已打开 WS' : '打开 WS'}</button>
                ${state.customerQaWorkspace ? renderVisibleCaptureButton() : ''}
                ${state.wsStatus !== '已连接' ? `<button class="btn small" data-ws-action="toggle-login-layout">${loginFocus ? '显示工作区' : '扩大登录区'}</button>` : ''}
                <button class="btn small" data-ws-action="probe" ${state.s5QaOffline ? 'disabled' : ''}>检测状态</button>
                <button class="btn small" data-ws-action="discover-conversations" ${collectionControlAttributes()}>读取可见会话列表</button>
                <button class="btn small primary ws-toolbar-collect" data-ws-action="collect-all-read" ${collectionControlAttributes('automaticHistory')}>采集完整私聊历史</button>
                <button class="btn small" data-ws-action="reconnect" ${state.s5QaOffline ? 'disabled' : ''}>重新连接</button>
                <button class="btn small" data-ws-action="reload" ${state.s5QaOffline ? 'disabled' : ''}>刷新页面</button>
                <button class="btn small danger" data-ws-action="close" ${state.s5QaOffline ? 'disabled' : ''}>关闭 WS</button>
                <button class="btn small ws-local-panels-toggle" data-ws-action="toggle-local-panels" aria-expanded="${state.localPanelsCollapsed ? 'false' : 'true'}" aria-controls="wsCenterPanel">${state.localPanelsCollapsed ? '展开本地面板' : '收起本地面板'}</button>
              </div>
            </div>
            <div id="wsBrowserHost" class="ws-browser-host"><div class="ws-browser-placeholder"><strong>${state.s5QaOffline ? '离线验收' : '官方 WS 页面会显示在这里'}</strong><span>${state.s5QaOffline ? '本机记录仍可查看。' : '用户自行登录；知客不会读取密码、Cookie 或二维码。'}</span></div></div>
            ${state.localPanelsCollapsed ? '' : `
            <div class="ws-local-workspace">
            <div class="ws-capture-panel ${state.captureCollapsed ? 'is-collapsed' : ''}">
              <div class="ws-capture-heading">
                <div><strong>手动导入私聊原文</strong><span>支持所选文字或粘贴记录；请核对发送者。手动原文不会自动获准 AI 分析。</span></div>
                <div class="ws-capture-heading-actions"><button class="btn small" data-ws-action="toggle-capture" aria-expanded="${state.captureCollapsed ? 'false' : 'true'}">${state.captureCollapsed ? '展开导入' : '收起导入'}</button>${state.captureCollapsed ? '' : '<select id="wsCaptureDirection"><option value="receive" ' + (state.captureDirection === 'receive' ? 'selected' : '') + '>无发送人：客户发来</option><option value="send" ' + (state.captureDirection === 'send' ? 'selected' : '') + '>无发送人：我发送</option></select>'}</div>
              </div>
              ${state.captureCollapsed ? '<div class="ws-capture-collapsed-note">导入区已收起，已保留当前草稿内容。</div>' : `<textarea id="wsVisibleChat" rows="4" placeholder="支持“我：… / 客户：…”以及带日期、时间、发送人的聊天文本">${esc(draft.captureText)}</textarea>
              <div id="wsCapturePreview" class="ws-capture-preview">${esc(capturePreviewText(captureRows, draft))}</div><div id="wsCaptureSenders">${renderCaptureSenders(captureRows, draft)}</div>
              <div class="ws-capture-actions">
                <span class="ws-muted">${current ? `当前会话：${esc(current.title || current.externalId)}` : '请先建立或选择本机会话'}</span>
                <button class="btn small" data-ws-action="capture-selection" ${state.s5QaOffline || state.busy.capture || visibleCaptureRequest ? 'disabled' : ''}>${state.busy.capture ? '读取中…' : '读取选中文字'}</button>
                ${state.customerQaWorkspace ? '' : renderVisibleCaptureButton()}
                <button class="btn small" data-ws-action="clear-capture">清空</button>
                <button class="btn small primary" data-ws-action="import-visible" ${!current || !captureRows.length || captureRows.some(row => !row.direction) || state.busy.import ? 'disabled' : ''}>${state.busy.import ? '保存处理中…' : '保存手动原文'}</button>
              </div>`}
            </div>
            <div class="ws-message-heading ${state.messageCollapsed ? 'is-collapsed' : ''}">
              <div class="ws-message-heading-copy"><strong>本地消息</strong><span>${state.historyCoverage.complete ? '本机已保存的完整聊天记录' : '仅显示本机已保存消息；后台采集当前不可用'} · 当前已加载：我方 ${loadedDirections.send} · 客户 ${loadedDirections.receive} · 待核实 ${loadedDirections.pending}</span></div>
              <div class="ws-message-heading-actions">${failedTranslations ? `<button class="btn small" data-ws-action="retry-failed">重试 ${failedTranslations} 条失败翻译</button>` : ''}<button class="btn small ws-message-toggle" data-ws-action="toggle-messages" aria-expanded="${state.messageCollapsed ? 'false' : 'true'}" aria-controls="wsMessagePanel">${state.messageCollapsed ? '展开本地消息' : '收起本地消息'}</button><button class="btn small ws-local-panels-toggle" data-ws-action="toggle-local-panels" aria-expanded="true" aria-controls="wsCenterPanel">彻底收起</button></div>
            </div>
            <div id="wsMessagePanel" class="ws-message-panel ${state.messageCollapsed ? 'is-collapsed' : ''}">${state.messageCollapsed ? '<div class="ws-message-collapsed-note">消息区已收起；本机历史保留，后台采集当前不可用。</div>' : `<div class="ws-message-list">${renderMessageRows()}</div>`}</div></div>`}
          </section>
          <aside id="wsAssistPanel" class="ws-assist-panel ws-chat-crm ${state.assistDrawerOpen ? 'is-open' : 'is-closed'}" aria-label="CRM客户档案与辅助工具" style="--ws-assist-column-width:${assistDrawerColumnWidth()}px;--ws-assist-drawer-width:${state.assistDrawerWidth}px">
            ${state.assistDrawerOpen ? '<button class="ws-assist-drawer-backdrop" data-ws-action="assist-backdrop" aria-label="关闭辅助面板" tabindex="-1"></button>' : ''}
            <button class="ws-assist-launcher" data-ws-action="open-assist-drawer" aria-expanded="${state.assistDrawerOpen ? 'true' : 'false'}" aria-controls="wsAssistDrawer" title="展开CRM客户档案">CRM</button>
            <div id="wsAssistDrawer" class="ws-assist-drawer ${state.assistDrawerOpen ? 'is-open' : 'is-closed'}" role="dialog" aria-modal="false" aria-labelledby="wsAssistDrawerTitle">
              <header class="ws-assist-drawer-header" data-assist-drawer-drag="true">
                <div class="ws-assist-drawer-title"><strong id="wsAssistDrawerTitle">${esc(assistDrawerTabMeta(state.assistDrawerTab).title)}</strong><span>${esc(assistDrawerTabMeta(state.assistDrawerTab).subtitle)}</span></div>
                <button id="wsAssistDrawerHandle" class="ws-assist-drawer-handle" data-ws-action="assist-drawer-handle" aria-label="拖动调整辅助面板宽度" title="拖动调整宽度">⋮</button>
                <button id="wsAssistDrawerClose" class="ws-assist-drawer-close" data-ws-action="close-assist-drawer" aria-label="关闭辅助面板">×</button>
              </header>
              ${renderWsAssistTabs()}
              <div id="wsAssistDrawerBody" class="ws-assist-drawer-body">
            <button class="ws-sidebar-collapse ws-sidebar-collapse-right" data-ws-action="toggle-right" aria-expanded="${state.assistDrawerOpen ? 'true' : 'false'}" aria-controls="wsAssistPanel" title="${state.assistDrawerOpen ? '收起辅助栏' : '展开辅助栏'}"><span aria-hidden="true">${state.assistDrawerOpen ? '›' : '‹'}</span><b>${state.assistDrawerOpen ? '收起' : '辅助'}</b></button>
            ${renderDataArchiveSummary()}
            ${renderHotProfile()}
            <section class="ws-card" data-assist-section="profile">
              <div class="ws-card-heading"><div><strong>客户资料</strong><span>所有 AI 字段均可人工修改后再保存</span></div></div>
              <div class="ws-customer-fields">
                <input id="wsCustomerName" placeholder="客户姓名" value="${esc(draft.customerName)}">
                <input id="wsCustomerPhone" placeholder="电话（可选）" value="${esc(draft.customerPhone)}">
                <input id="wsCustomerCountry" placeholder="国家/地区" value="${esc(draft.customerCountry)}">
                <input id="wsCustomerLanguage" placeholder="客户语言" value="${esc(draft.customerLanguage)}">
                <input id="wsCustomerProduct" placeholder="产品兴趣" value="${esc(draft.customerProduct)}">
                <input id="wsCustomerBudget" placeholder="预算" value="${esc(draft.customerBudget)}">
                <input id="wsCustomerStage" placeholder="客户阶段" value="${esc(draft.customerStage)}">
                <input id="wsCustomerIntent" placeholder="意向等级" value="${esc(draft.customerIntent)}">
                <input id="wsCustomerTags" class="ws-span-2" placeholder="标签，用逗号或顿号分隔" value="${esc(draft.customerTags)}">
                <textarea id="wsCustomerNote" rows="3" placeholder="备注或 AI 摘要">${esc(draft.customerNote)}</textarea>
              </div>
              <button class="btn small ws-full-button" data-ws-action="save-customer" ${!current || state.busy.customer ? 'disabled' : ''}>${state.busy.customer ? '保存中…' : '确认并保存到客户中心'}</button>
              <div class="ws-customer-match" id="wsCustomerMatch">${matchHtml}</div>
            </section>
            <section class="ws-card ws-translation-card" data-assist-section="diagnostics">
              <div class="ws-card-heading"><div><strong>翻译控制</strong><span id="wsTranslationStatus">${esc(state.translationStatus)}</span></div><label class="ws-switch"><input id="wsTranslateEnabled" type="checkbox" ${state.settings.enabled ? 'checked' : ''}><span>总开关</span></label></div>
              <div class="ws-control-grid">
                <label><input id="wsReceiveEnabled" type="checkbox" ${state.settings.receive ? 'checked' : ''}> 自动翻译客户消息</label>
                <label><input id="wsSendEnabled" type="checkbox" ${state.settings.send ? 'checked' : ''}> 自动翻译发送内容</label>
                <label><input id="wsShowOriginal" type="checkbox" ${state.settings.showOriginal ? 'checked' : ''}> 显示原文</label>
                <label>接收译为<select id="wsTargetLanguage">${languageOptions(state.settings.targetLanguage)}</select></label>
                <label class="ws-wide-control">发送译为<select id="wsSendLanguage">${languageOptions(state.settings.sendLanguage, true)}</select></label>
              </div>
              <p class="ws-muted">发送选择“自动识别”时使用当前会话 AI 识别语言；无法确定时会要求人工选择。关闭总开关只停止自动调用，不删除方向偏好或历史译文。</p>
            </section>
             <section class="ws-card ws-ai-card" data-assist-section="ai">
              <div class="ws-card-heading"><div><strong>${state.customerQaWorkspace ? '客户自述' : 'AI 分析'}</strong><span>${state.customerQaWorkspace ? '从本次私聊原文提取职业、年龄和投资年限' : state.historyCoverage.complete ? `当前客户完整聊天 ${state.historyCoverage.loaded} 条` : '完整历史采集完成后分析全部客户聊天'} · 队列 ${Number(state.aiQueueStats.queued || 0)} 待处理 / ${Number(state.aiQueueStats.retryable || 0)} 待重试 / ${Number(state.aiQueueStats.deadLetter || 0)} 死信</span></div><label class="ws-switch"><input id="wsAiEnabled" type="checkbox" ${state.aiEnabled ? 'checked' : ''}><span>${state.customerQaWorkspace ? '本机提取' : 'AI 开关'}</span></label></div>
              <div id="wsAiBackgroundError" class="ws-error-line" ${state.aiBackgroundError ? '' : 'hidden'}><span data-ws-ai-error-text>${esc(state.aiBackgroundError || '')}</span><button class="btn small" data-ws-action="resume-ai-queue">立即重试</button></div>
              <button class="btn small primary ws-full-button" data-ws-action="analyze" ${!current || !state.messages.length || !state.aiEnabled || state.aiBusy ? 'disabled' : ''}>${state.customerQaWorkspace ? (state.aiBusy ? '提取中…' : '提取客户自述') : state.aiBusy ? '分析中…' : state.analysis ? '重新分析当前聊天' : '分析当前聊天'}</button>
              <div class="ws-analysis-content">${renderAnalysis()}</div>
            </section>
            ${renderBroadcastCard()}
            ${renderWsExportCard()}
            <section class="ws-card" data-assist-section="reply">
              <div class="ws-card-heading"><div><strong>跟进记录</strong><span>保存前创建本机快照，失败自动回滚</span></div></div>
              <textarea id="wsFollowupNote" rows="3" placeholder="本次跟进结果">${esc(draft.followupNote)}</textarea>
              <label class="ws-follow-date">下次跟进 <input id="wsNextFollow" type="date" value="${esc(draft.nextFollow)}"></label>
              <button class="btn small ws-full-button" data-ws-action="save-followup" ${!current || state.busy.followup ? 'disabled' : ''}>${state.busy.followup ? '保存中…' : '保存跟进'}</button>
            </section>
            <section class="ws-card" data-assist-section="reply">
              <div class="ws-card-heading"><div><strong>回复建议</strong><span>默认只预览或复制，绝不自动发送</span></div></div>
              <textarea id="wsReplyInput" rows="3" placeholder="输入或采用 AI 回复建议">${esc(draft.replyInput)}</textarea>
              <div class="ws-reply-actions"><button class="btn small" data-ws-action="translate-reply" ${!current || state.busy.reply ? 'disabled' : ''}>手动翻译预览</button><button class="btn small primary" data-ws-action="copy-reply" ${!current || state.busy.reply ? 'disabled' : ''}>${state.busy.reply ? '处理中…' : '确认并复制'}</button></div>
              <div id="wsReplyPreview" class="ws-reply-preview">${draft.replyError ? `<p class="ws-error-line">${esc(draft.replyError)}</p>` : draft.replyPreview ? `<div class="ws-reply-warning">发送前请人工确认译文。</div><strong>预览 · ${esc(draft.replyPreviewLanguage || '原文')}</strong><p>${esc(draft.replyPreview)}</p>` : '<span class="ws-muted">尚未生成预览。</span>'}</div>
              ${replyHistory ? `<div class="ws-reply-history"><strong>最近复制记录</strong><ul>${replyHistory}</ul></div>` : ''}
            </section>
              </div>
            </div>
          </aside>
        </div>
        ${state.wsWorkspaceView === 'chat' ? '' : renderWsFlowStrip()}
        `}
      </div>
      </div>
    `;
    const sameCollection = previousModule === modulePurpose && state.wsWorkspaceView === 'collection' &&
      previousWorkspacePage?.dataset.wsWorkspacePage === 'collection' && previousWorkspacePage.dataset.wsAccountId === state.activeAccountId;
    const coverageOpen = sameCollection && previousWorkspacePage.querySelector('[data-ordinary-coverage]')?.open;
    const openCollectionFolds = sameCollection
      ? Array.from(previousWorkspacePage.querySelectorAll('details[data-collection-fold][open]'), el => el.dataset.collectionFold)
      : [];
    const fields = sameCollection && previousWorkspacePage.querySelector('.ordinary-binding-fields');
    const focusedField = fields && fields.contains(document.activeElement) ? document.activeElement : null;
    const diagnosticsOpen = sameCollection && previousWorkspacePage.querySelector('[data-history-diagnostics]')?.open;
    mountWsWorkbenchShell(target, markup);
    restoreWorkspaceNavScroll();
    for (const key of openCollectionFolds) {
      const fold = target.querySelector('details[data-collection-fold="' + key + '"]');
      if (fold) fold.open = true;
    }
    if (fields) {
      const nextFields = target.querySelector('.ordinary-binding-fields');
      if (nextFields && nextFields !== fields && nextFields.dataset.bindingAccount === fields.dataset.bindingAccount) {
        nextFields.replaceWith(fields);
        focusedField?.focus({ preventScroll: true });
      }
    }
    if (coverageOpen) {
      const details = target.querySelector('[data-ordinary-coverage]');
      if (details) details.open = true;
    }
    if (state.wsWorkspaceView === 'collection' && modulePurpose !== 'group-monitor' && !state.s5QaOffline) {
      const page = wsWorkspacePageState('collection');
      if (page.panel === 'results' && !allResults.busy && !allResults.timer) {
        allResults.timer = setTimeout(() => {
          allResults.timer = null;
          void refreshAllResults();
        }, Math.max(0,15000-(Date.now()-allResults.checkedAt)));
      }
      if (page.panel === 'results') {
        for (const section of ['tools','tasks']) {
          const ctx = resultContext(section);
          if (!ctx) continue;
          const targetPage = wsWorkspacePageState('collection',ctx.accountId);
          if (targetPage['autoResult'+section] === ctx.generation) continue;
          targetPage['autoResult'+section] = ctx.generation;
          queueMicrotask(() => {
            if (!contextCurrent(ctx)) return;
            if (section === 'tools') void handleAction('ordinary-history-status');
            else void loadResultTasks(ctx);
          });
        }
      }
    }
    if (diagnosticsOpen) {
      const diagnostics = target.querySelector('[data-history-diagnostics]');
      if (diagnostics) diagnostics.open = true;
    }
    const mountedWorkspacePage = $('[data-ws-workspace-page]');
    if (mountedWorkspacePage) mountedWorkspacePage.scrollTop = wsWorkspacePageState().scrollTop;
    const mountedAssistBody = $('#wsAssistDrawerBody');
    if (mountedAssistBody) {
      const maxTop = Math.max(0, Number(mountedAssistBody.scrollHeight || 0) - Number(mountedAssistBody.clientHeight || 0));
      const maxLeft = Math.max(0, Number(mountedAssistBody.scrollWidth || 0) - Number(mountedAssistBody.clientWidth || 0));
      mountedAssistBody.scrollTop = Math.min(Math.max(0, preservedAssistScrollTop), maxTop);
      mountedAssistBody.scrollLeft = Math.min(Math.max(0, preservedAssistScrollLeft), maxLeft);
    }
    updateStatusDom();
    rendering = false;
    const browserHost = $('#wsBrowserHost');
    if (browserHost && typeof ResizeObserver === 'function' && browserResizeObservedHost !== browserHost) {
      browserResizeObserver?.disconnect?.();
      browserResizeObserver = new ResizeObserver(() => {
        if (state.active) queueResizeWsView();
      });
      browserResizeObservedHost = browserHost;
      browserResizeObserver.observe(browserHost);
    }
    if (options.skipNativeResize !== true) queueResizeWsView();
  }

  async function saveSettings(sequence, context, snapshot) {
    context ||= captureContext();
    const current = activeConversation();
    if (!current || !contextCurrent(context)) return;
    const settings = snapshot || { ...state.settings, aiEnabled: state.aiEnabled };
    try {
      const saved = await api('/api/ws/settings?conversationId=' + encodeURIComponent(current.id), {
        method: 'PUT',
        body: JSON.stringify(settings),
      }, context);
      if (sequence !== settingsSaveSequence || !contextCurrent(context)) return;
      state.settings = core.normalizeTranslationSettings(saved);
      state.aiEnabled = saved.aiEnabled !== false;
      state.translationStatus = state.settings.enabled ? `${core.translationMode(state.settings)} · 设置已保存` : '翻译已关闭 · 手动翻译仍可用';
    } catch (error) {
      if (sequence === settingsSaveSequence && contextCurrent(context)) {
        state.error = '翻译设置保存失败：' + error.message;
        toast(state.error, 'x');
      }
    }
  }
  function queueSaveSettings() {
    clearTimeout(settingsSaveTimer);
    const sequence = ++settingsSaveSequence;
    const context = captureContext();
    const snapshot = { ...state.settings, aiEnabled: state.aiEnabled };
    settingsSaveTimer = setTimeout(() => saveSettings(sequence, context, snapshot), 220);
  }
  function sendLanguage() {
    if (state.settings.sendLanguage && state.settings.sendLanguage !== '自动识别') return state.settings.sendLanguage;
    const draft = currentDraft();
    return text(draft.customerLanguage || state.analysis?.language || activeConversation()?.language);
  }
  function translationDestination(direction) {
    if (direction === 'receive') return state.settings.targetLanguage || '中文';
    const language = sendLanguage();
    if (!language) throw new Error('尚未识别客户语言，请在“发送译为”中选择语言，或先运行 AI 分析。');
    return language;
  }
  async function translationServiceStatus(context = captureContext()) {
    assertContext(context);
    if (!window.zhikeAI?.request || !window.zhikeAI?.status) throw new Error('当前没有可用的 AI 翻译服务。');
    const status = await window.zhikeAI.status().catch(() => ({ configured: false }));
    assertContext(context);
    if (!status.configured) throw new Error('请先在 GPT 运营助手中配置 AI 服务；原文已保留。');
    state.translationStatus = `翻译服务正常 · ${status.providerName || status.provider || 'AI'}`;
    return status;
  }
  async function translateText(originalText, direction, context = captureContext()) {
    const source = text(originalText);
    if (!source) throw new Error('原文为空，无法翻译。');
    assertContext(context);
    await translationServiceStatus(context);
    const destination = translationDestination(direction);
    const prompt = `请把下面${direction === 'receive' ? '客户发来的' : '准备发送给客户的'}内容翻译成${destination}。只返回译文，不要解释，不要添加引号，不要改变数字、网址或联系方式：\n${source.slice(0, 9600)}`;
    const result = await window.zhikeAI.request({
      assistantMode: 'general',
      analysisDepth: 'standard',
      input: prompt,
      context: { feature: 'ws-translation', direction, targetLanguage: destination },
    });
    assertContext(context);
    const translated = text(result?.text);
    if (!translated) throw new Error('翻译服务没有返回译文。');
    assertContext(context);
    state.translationStatus = `翻译服务正常 · ${result.providerName || 'AI'}`;
    return { translated, destination };
  }
  async function persistMessage(message, context = captureContext(message?.conversationId)) {
    assertContext(context);
    const saved = await api('/api/ws/messages', { method: 'POST', body: JSON.stringify(message) }, context);
    assertContext(context);
    const index = state.messages.findIndex(item => String(item.id) === String(saved.id) || (message.externalId && item.externalId === message.externalId));
    if (index >= 0) state.messages[index] = saved;
    else state.messages.push(saved);
    state.messages = core.dedupeMessages(state.messages);
    return saved;
  }
  async function markTranslationFailure(message, error, context = captureContext(message?.conversationId)) {
    try {
      return await persistMessage({
        ...message,
        id: message.id,
        conversationId: message.conversationId,
        externalId: message.externalId,
        translationStatus: 'failed',
        translationError: String(error?.message || error || '翻译失败').slice(0, 500),
      }, context);
    } catch { return message; }
  }
  async function translateMessage(id, parentContext = null) {
    const message = state.messages.find(item => String(item.id) === String(id));
    if (!message || messageContentCleared(message)) return;
    const context = parentContext || captureContext(message.conversationId);
    const busyKey = translationBusyKey(id, context);
    if (!contextCurrent(context) || state.translationBusy.has(busyKey)) return;
    state.translationBusy.add(busyKey);
    render();
    try {
      const result = await translateText(message.originalText, message.direction, context);
      assertContext(context);
      await persistMessage({
        ...message,
        id: message.id,
        conversationId: message.conversationId,
        externalId: message.externalId,
        translatedText: result.translated,
        targetLanguage: result.destination,
        translationStatus: 'translated',
        translationError: '',
      }, context);
      if (contextCurrent(context)) toast('单条消息翻译已保存');
    } catch (error) {
      if (contextCurrent(context)) await markTranslationFailure(message, error, context);
      if (contextCurrent(context)) toast(error.message + ' 原文仍保留。', 'x');
    } finally {
      state.translationBusy.delete(busyKey);
      if (contextCurrent(context)) render();
    }
  }
  function capturePreviewText(rows, draft) {
    const receive = rows.filter(row => row.direction === 'receive').length, send = rows.filter(row => row.direction === 'send').length;
    const progress = draft.captureImport;
    const saved = progress && progress.fingerprint === core.visibleChatFingerprint(rows) ? ` · 本次已确认保存 ${progress.committed}/${rows.length} 条，可重复提交续传` : '';
    return `识别 ${rows.length} 条：客户 ${receive}，我方 ${send}，待核对 ${rows.length - receive - send}${saved}。原文保留至手动清空。`;
  }
  function renderCaptureSenders(rows, draft) {
    const names = [...new Set(rows.filter(row => row.sender).map(row => row.sender))];
    return names.map(name => {
      const direction = rows.find(row => row.sender === name)?.direction || '';
      return `<label>${esc(name)} <select data-ws-import-sender="${esc(name)}" aria-label="发送者 ${esc(name)} 的身份"><option value="">请选择身份</option><option value="receive" ${direction === 'receive' ? 'selected' : ''}>客户</option><option value="send" ${direction === 'send' ? 'selected' : ''}>我方</option></select></label>`;
    }).join('');
  }
  async function importVisible(context = captureContext()) {
    if (state.busy.import) return;
    assertContext(context);
    const current = activeConversation(), draft = currentDraft();
    const importType = core.detectChatImportType?.(draft.captureText) || { type: 'unknown', reason: 'insufficient-group-evidence', senderCount: 0 };
    const rows = core.parseVisibleChat(draft.captureText, state.captureDirection, draft.captureSenderDirections);
    if (!current) { toast('请先建立或选择本机会话。', 'x'); return; }
    if (!canManuallyProcessConversation(current)) { toast(isExplicitGroupConversation(current) ? ordinaryGroupExclusionMessage() : '当前聊天类型尚未确认是一对一会话，已停止导入。', 'x'); return; }
    if (importType.type === 'group') { toast(`检测到明确的 WhatsApp 群聊导出；${ordinaryGroupExclusionMessage('客户采集、AI 分析或提醒')}`, 'x'); return; }
    if (importType.reason === 'multiple-senders') { toast(`检测到 ${Number(importType.senderCount || 0)} 位发言人，无法确认为一对一聊天；请导入单个客户的一对一记录。`, 'x'); return; }
    if (!rows.length) { toast('请先选择或粘贴私聊原文。', 'x'); return; }
    if (rows.some(row => !row.direction)) { toast('请先核对每位发送者是客户还是我方，未确认前不会保存。', 'x'); return; }
    if (rows.some(row => row.text.length > 128000)) { toast('有单条消息超过本机保存上限 128000 字符，未截断或保存，请拆分后重试。原文仍保留。', 'x'); return; }
    const request = {}; state.busy.import = request; state.error = '';
    const fingerprint = core.visibleChatFingerprint(rows);
    const progress = draft.captureImport?.fingerprint === fingerprint ? draft.captureImport : { fingerprint, baseOrder: state.messages.reduce((max, item) => Math.max(max, Number(item.order) || 0), 0), committed: 0, total: rows.length };
    draft.captureImport = progress;
    render();
    try {
      const occurrences = new Map();
      const messages = rows.map((row, index) => {
        const identity = `${current.id}|${row.timestamp}|${row.sender}|${row.direction}|${row.text}`;
        const occurrence = occurrences.get(identity) || 0;
        occurrences.set(identity, occurrence + 1);
        return {
        externalId: row.timestamp
          ? 'visible-' + stableHash(identity) + (occurrence ? `-repeat-${occurrence}` : '')
          : 'manual-' + stableHash(`${current.id}|${fingerprint}|${index}|${row.direction}|${row.text}`),
        direction: row.direction, originalText: row.text, order: progress.baseOrder + index + 1, translationStatus: 'none',
        data: { source: 'user-visible-selection', batchFingerprint: fingerprint, sourceRecordIndex: index, timestamp: row.timestamp, sender: row.sender },
      }; });
      // Fixed boundaries make every chunk retryable after a timeout or partial save.
      // The server's fingerprint and external IDs remain the authority for deduplication.
      let inserted = 0, existed = 0;
      for (let offset = 0; offset < messages.length; offset += 50) {
        assertContext(context);
        const chunk = messages.slice(offset, offset + 50);
        const result = await api('/api/ws/messages/batch', { method: 'POST', timeout: 30000,
          body: JSON.stringify({ conversationId: current.id, fingerprint: `${fingerprint}:part:${offset}`, messages: chunk }),
        }, context);
        assertContext(context);
        const stored = Array.isArray(result.messages) ? result.messages : [];
        if (stored.length !== chunk.length || chunk.some((message, index) => stored[index]?.externalId !== message.externalId || stored[index]?.originalText !== message.originalText || stored[index]?.direction !== message.direction)) throw new Error('本机返回的保存结果不完整，未将该批次标记完成。');
        state.messages = core.dedupeMessages([...state.messages, ...stored]);
        inserted += Number(result.inserted ?? stored.filter(item => !item.existed).length);
        existed += Number(result.existed || 0);
        progress.committed = Math.max(progress.committed, offset + chunk.length);
        render();
      }
      const conversation = state.conversations.find(item => String(item.id) === String(current.id));
      if (conversation) { conversation.lastMessageText = rows.at(-1).text.slice(0, 4000); conversation.lastMessageAt = nowIso(); conversation.updatedAt = conversation.lastMessageAt; }
      toast(`手动原文已保存 ${inserted} 条${existed ? `，已存在 ${existed} 条` : ''}；输入已保留，可核对后清空。`);
    } catch (error) {
      if (contextCurrent(context)) { state.error = `已确认保存 ${progress.committed}/${rows.length} 条；原文与发送者映射已保留，可重试续传：` + error.message; toast(state.error, 'x'); }
    } finally {
      if (state.busy.import === request) state.busy.import = false;
      if (contextCurrent(context)) render();
    }
  }
  async function captureSelection() {
    if (state.s5QaOffline || state.busy.capture) return;
    const current = activeConversation();
    if (!current || !canManuallyProcessConversation(current) || isGroupMonitorAccount()) { toast('请先选择已确认的一对一会话，再读取所选文字。', 'x'); return; }
    const context = captureContext(current.id);
    state.busy.capture = true;
    render();
    try {
      const result = await wsBridge('capture-selection', context);
      assertContext(context);
      if (String(result?.accountId || '') !== context.accountId || result.supported !== true) throw new Error('未能确认文字来自当前普通账号的一对一会话。');
      const identity = value => {
        const id = text(value).match(/(?:^|\D)(\d{8,15})@(c\.us|s\.whatsapp\.net|lid)(?![\w.])/i);
        if (!id) return null;
        return id[2].toLowerCase() === 'lid' ? { kind: 'lid', value: id[1] } : { kind: 'phone', value: core.normalizePhone(id[1]) };
      };
      const actual = identity(result.conversationKey);
      const expected = [current.externalId, current.data?.conversationKey, current.data?.contactJid].map(identity).filter(item => item && item.kind === actual?.kind);
      if (expected.length && !expected.some(item => item.value === actual.value)) throw new Error('前台聊天与所选本机会话不同，未读取文字。');
      const selected = text(result?.text);
      if (!selected) throw new Error('没有读取到选中文字。请先在 WS 页面拖动选择允许处理的聊天内容。');
      currentDraft().captureText = selected;
      state.mobilePanel = 'center';
      toast('已读取当前选中的可见文字，请确认识别结果后保存');
    } catch (error) {
      if (!state.s5QaOffline && contextCurrent(context)) toast(error.message, 'x');
    } finally {
      if (contextCurrent({ ...context, conversationId: '' })) {
        state.busy.capture = false;
        render();
      }
    }
  }

  async function analyzeConversation(context = captureContext()) {
    const current = activeConversation();
    assertContext(context);
    if (state.aiBusy || !state.aiEnabled) return { ok: false, disabled: true };
    if (!current || !isAutomaticDirectConversation(current)) {
      toast('请选择已确认的一对一聊天。', 'x');
      return { ok: false, pending: true };
    }
    if (!state.customerQaWorkspace && !window.confirm('本次分析会把采集到的私聊原文经本机脱敏后提交给当前 AI 服务，并可能产生费用。确认继续？')) return { ok: false, cancelled: true };
    state.aiBusy = true;
    state.error = '';
    state.aiBackgroundError = '';
    const pendingPump = cancelBackgroundAiPump();
    const controller = new AbortController();
    let expired = false;
    const taskTimer = setTimeout(() => { expired = true; controller.abort(); }, core.WS_ANALYSIS_LIMITS.taskTimeoutMs);
    manualAiController = controller;
    render();
    try {
      await pendingPump.catch(() => {});
      const result = await analyzeStoredConversation(current, { ...context, signal: controller.signal },
        { signal: controller.signal, coverage: manualAnalysisCoverage(current) });
      if (!result.ok) {
        if (contextCurrent(context)) {
          if (result.emptyFacts) {
            state.analysis = null;
            state.analysisMeta = null;
            state.crmSyncStatus = '';
          }
          if (expired) toast('AI 分析超过单次任务总时限，已保留已完成的分段。', 'x');
          else if (!result.cancelled) toast(result.reason || '当前聊天等待分析。', 'x');
        }
        return result;
      }
      assertContext(context);
      state.analysis = result.analysis;
      state.analysisMeta = result.analysisMeta;
      state.analysisRefreshPending.delete(String(current.id));
      seedDraftFromAnalysis();
      state.crmSyncStatus = '分析已保存，等待人工审核';
      toast(state.customerQaWorkspace ? '已提取客户自述，请核对原文后补入档案。' : 'AI 分析已保存，审核后可应用到客户档案。');
      return result;
    } finally {
      clearTimeout(taskTimer);
      if (manualAiController === controller) manualAiController = null;
      if (contextCurrent(context)) {
        state.aiBusy = false;
        render();
        scheduleEnabledAiAccounts();
      }
    }
  }

  async function approveAnalysisForCrm() {
    const current = activeConversation();
    const analysis = state.analysisMeta;
    if (!current || !analysis?.id || state.aiBusy || isGroupMonitorAccount()) return;
    const context = captureContext(current.id);
    if (String(analysis.conversationId || '') !== context.conversationId || String(analysis.accountId || '') !== context.accountId) return;
    const reviewPrompt = state.customerQaWorkspace
      ? '确认将这些自述补入该客户档案的空白字段？' : '确认将这份分析中有原文证据的空白字段补入客户档案，并应用跟进建议？';
    if (!window.confirm(reviewPrompt)) return;
    state.aiBusy = true;
    render();
    try {
      const result = await syncAnalysisToCrm(current, analysis, context);
      if (!contextCurrent(context)) return;
      if (!result.ok) throw new Error(result.reason || '分析审核写入失败。');
      if (analysis.job?.id && !result.skipped) await finishCrmSync(analysis.job, analysis, context);
      if (contextCurrent(context)) toast(result.reason || '已应用审核通过的分析。');
    } catch (error) {
      if (contextCurrent(context)) toast(error.message, 'x');
    } finally {
      if (contextCurrent(context)) { state.aiBusy = false; render(); }
    }
  }

  function customerProfileFromDraft(current) {
    const draft = currentDraft();
    return {
      wsExternalId: current.externalId,
      conversationId: current.id,
      phone: text(draft.customerPhone),
      name: text(draft.customerName) || current.title || '未命名客户',
      country: text(draft.customerCountry),
      language: text(draft.customerLanguage),
      productInterest: text(draft.customerProduct),
      budget: text(draft.customerBudget),
      customerStage: text(draft.customerStage),
      intent: text(draft.customerIntent),
      note: text(draft.customerNote),
      tags: text(draft.customerTags).split(/[、,，;；]+/).map(text).filter(Boolean).slice(0, 30),
      aiSummary: state.analysis?.summary || '',
      intentScore: state.analysis?.intentScore ?? '',
      emotion: state.analysis?.emotion || '',
      wsAccountId: String(state.activeAccountId || 'default'),
      account: state.analysis?.contact?.account || '',
      source: 'WhatsApp',
      channel: 'WhatsApp',
      assistant: '未分配',
    };
  }
  function applyProfileToCustomer(customer, profile) {
    return core.mergeCustomerProfile(customer, profile);
  }
  async function saveCustomerTo() {
    const current = activeConversation();
    const host = getHost();
    if (state.busy.customer) return;
    if (!current || !host) { toast('请先建立或选择本机会话。', 'x'); return; }
    const context = captureContext(current.id);
    if (isGroupMonitorAccount() || !isAutomaticDirectConversation(current)) return;
    const profile = customerProfileFromDraft(current);
    // The group monitor owns identity. A phone copied from a chat draft is
    // business context and must not become a new customer identifier.
    for (const field of ['phone', 'tags', 'source', 'channel', 'assistant']) delete profile[field];
    const operation = state.busy.customer = { ownsView: true, writing: false };
    const isCurrent = () => ownsCustomerOperation(operation, context);
    render();
    let before = null;
    let customer;
    try {
      const eligibility = await analysisEligibility(current, context);
      if (!isCurrent()) return;
      if (!eligibility.eligible) throw new Error(eligibility.reason || '请先在专用 WS 确认对应群成员并关联客户档案。');
      const customerId = String(eligibility.customerId || '');
      const getCustomer = () => host.state.customers.find(item => String(item.id) === customerId && !item.deleted);
      if (!getCustomer()) throw new Error('客户档案尚未刷新，请重新加载。');
      if (await host.snapshotBeforeWrite?.('WS 客户保存前自动快照') === false || !isCurrent()) return;
      const scope = await analysisEligibility(current, context);
      if (!isCurrent()) return;
      if (!scope.eligible || String(scope.customerId) !== customerId || !getCustomer()) throw new Error(scope.reason || '客户关联已更新，请重新加载。');
      const linked = await api('/api/ws/conversations', {
        method: 'POST',
        body: JSON.stringify({ id: current.id, externalId: current.externalId, customerId, language: profile.language }),
      }, context);
      if (!isCurrent()) return;
      customer = getCustomer();
      if (!customer || String(linked?.id) !== context.conversationId
        || String(linked?.accountId) !== context.accountId || String(linked?.customerId) !== customerId) {
        throw new Error('客户关联已更新，请重新加载。');
      }
      Object.assign(activeConversation(), linked);
      before = JSON.parse(JSON.stringify(customer));
      operation.writing = true;
      applyProfileToCustomer(customer, profile);
      host.persist();
      await host.flushStateWrites();
      if (isCurrent()) {
        toast('客户档案已更新并关联当前会话');
        void loadHotProfile(context, false);
        void loadDataArchive(context, false);
      }
    } catch (error) {
      if (before) {
        for (const key of Object.keys(customer)) if (!Object.hasOwn(before, key)) delete customer[key];
        Object.assign(customer, before);
        host.persist();
        await host.flushStateWrites().catch(() => {});
      }
      if (isCurrent()) toast('客户资料未保存：' + error.message, 'x');
    } finally {
      if (state.busy.customer === operation) { state.busy.customer = false; render(); }
    }
  }
  async function saveFollowup() {
    const current = activeConversation();
    const host = getHost();
    const draft = currentDraft();
    if (state.busy.followup) return;
    if (!current || !host) { toast('请先建立会话。', 'x'); return; }
    const context = captureContext(current.id);
    const customerId = String(current.customerId || '');
    const getCustomer = () => host.state.customers.find(item => String(item.id) === customerId && !item.deleted);
    let customer = getCustomer();
    if (!customer) { toast('请先确认并保存客户资料，再登记跟进。', 'x'); return; }
    const draftNote = draft.followupNote;
    const note = text(draftNote);
    const nextDate = draft.nextFollow || '';
    if (!note) { toast('请填写本次跟进结果。', 'x'); return; }
    const recentDuplicate = host.state.followups.find(item => String(item.customerId) === customerId && text(item.note || item.result) === note && text(item.nextDate) === nextDate && Date.now() - Date.parse(item.date || 0) < 120000);
    if (recentDuplicate) { toast('相同跟进刚刚已经保存，未重复写入。'); return; }
    const operation = state.busy.followup = { writing: false };
    const isCurrent = () => state.busy.followup === operation && contextCurrent(context) && ownsWorkspace() && state.wsWorkspaceView === 'chat';
    const runId = state.collectionRun?.id;
    render();
    let before = null;
    let committed = false;
    try {
      if (await host.snapshotBeforeWrite?.('WS 跟进保存前自动快照') === false || !isCurrent()) return;
      customer = getCustomer();
      if (!customer || String(activeConversation()?.customerId || '') !== customerId) throw new Error('客户关联已变更，请重新确认。');

      const operationId = 'ws-follow-' + Date.now().toString(36) + '-' + stableHash(current.id + note + nextDate);
      const record = {
        id: 'FWS-' + Date.now().toString(36) + '-' + stableHash(operationId),
        customerId: customer.id,
        customer: customer.name,
        phone: customer.rawPhone || customer.phone || '',
        date: nowIso(),
        method: 'WhatsApp',
        registration: '',
        result: note,
        note,
        nextDate,
        wsConversationId: current.id,
        wsOperationId: operationId,
      };
      const tasks = host.state.settings.operatingTasks || [];
      before = { followups: host.state.followups.slice(), tasks: tasks.map(task => ({ ...task })), lastFollow: customer.lastFollow, due: customer.due };
      operation.writing = true;
      host.state.followups.unshift(record);
      customer.lastFollow = record.date.slice(0, 10);
      customer.due = nextDate || customer.due;
      if (nextDate) {
        const existingTask = tasks.find(item => !item.done && String(item.wsConversationId || '') === String(current.id));
        const taskInput = {
          title: `跟进 ${customer.name || customer.rawPhone || customer.phone}`,
          due: nextDate,
          customerId: customer.id,
          owner: customer.assistant || '未分配',
          priority: /高|紧急|urgent|hot/i.test(String(state.analysis?.urgency || '')) || Number(state.analysis?.intentScore || 0) >= 80 ? 'high' : 'normal',
          note,
        };
        if (existingTask) Object.assign(existingTask, taskInput, { updatedAt: nowIso(), wsConversationId: current.id, wsOperationId: operationId });
        else {
          const task = window.ZhikeOperationsCore?.createTask?.(taskInput, host.state.customers) || { id: `TWS-${Date.now().toString(36)}`, ...taskInput, done: false, createdAt: nowIso(), updatedAt: nowIso() };
          host.state.settings.operatingTasks = [{ ...task, wsConversationId: current.id, wsOperationId: operationId }, ...tasks];
        }
      }
      host.persist();
      await host.flushStateWrites();
      committed = true;
      if (draft.followupNote === draftNote && draft.nextFollow === nextDate) {
        draft.followupNote = '';
        draft.nextFollow = '';
      }
      host.activity('WS 工作台登记跟进：' + customer.name);
      await host.flushStateWrites();
      if (isCurrent() && runId && state.collectionRun?.id === runId) {
        try { await api('/api/ws/collection-items', { method: 'PATCH', body: JSON.stringify({ runId, conversationId: current.id, followupStatus: 'confirmed', nextFollowupAt: nextDate }) }, context); }
        catch (error) { if (isCurrent()) state.error = `跟进同步失败：${String(error?.message || '本机接口异常').slice(0, 240)}`; }
      }
      if (isCurrent()) toast(nextDate ? '跟进记录与下一次任务已同步保存' : '跟进记录已保存');
    } catch (error) {
      if (before && !committed) {
        core.restoreFollowupSnapshot(host.state, customer, { followups: before.followups, customer: { lastFollow: before.lastFollow, due: before.due } });
        host.state.settings.operatingTasks = before.tasks;
        host.persist();
        await host.flushStateWrites().catch(() => {});
      }
      if (isCurrent()) toast(committed ? '跟进记录已保存，操作记录暂未同步。' : '跟进保存失败：' + error.message, 'x');
    } finally {
      if (state.busy.followup === operation) { state.busy.followup = false; render(); }
    }
  }

  function useAiReply() {
    const suggestion = text(state.analysis?.replySuggestion);
    if (!suggestion) { toast('当前分析没有回复建议。', 'x'); return; }
    const draft = currentDraft();
    draft.replyInput = suggestion;
    draft.replyPreview = '';
    draft.replyPreviewSource = '';
    draft.replyError = '';
    render();
    requestAnimationFrame(() => $('#wsReplyInput')?.focus());
  }
  async function translateReply() {
    const context = captureContext();
    const draft = currentDraft();
    const input = text(draft.replyInput || $('#wsReplyInput')?.value);
    if (!input) { toast('请先输入回复内容。', 'x'); return null; }
    state.busy.reply = true;
    draft.replyError = '';
    render();
    try {
      assertContext(context);
      const result = await translateText(input, 'send', context);
      assertContext(context);
      draft.replyPreview = result.translated;
      draft.replyPreviewSource = input;
      draft.replyPreviewLanguage = result.destination;
      return result.translated;
    } catch (error) {
      if (contextCurrent(context)) { draft.replyError = error.message + ' 原文仍可继续使用。'; toast(error.message, 'x'); }
      return null;
    } finally {
      if (contextCurrent(context)) { state.busy.reply = false; render(); }
    }
  }
  async function copyReply() {
    const current = activeConversation();
    const draft = currentDraft();
    const input = text(draft.replyInput || $('#wsReplyInput')?.value);
    if (state.busy.reply) return;
    if (!current || !input) { toast('请先输入回复内容。', 'x'); return; }
    const context = captureContext(current.id);
    state.busy.reply = true;
    draft.replyError = '';
    render();
    try {
      assertContext(context);
      let output = input;
      let language = '原文';
      if (core.shouldTranslate(state.settings, 'send')) {
        if (draft.replyPreviewSource === input && draft.replyPreview) {
          output = draft.replyPreview;
          language = draft.replyPreviewLanguage || sendLanguage();
        } else {
          const result = await translateText(input, 'send', context);
          assertContext(context);
          output = result.translated;
          language = result.destination;
          draft.replyPreview = output;
          draft.replyPreviewSource = input;
          draft.replyPreviewLanguage = language;
        }
      } else {
        draft.replyPreview = input;
        draft.replyPreviewSource = input;
        draft.replyPreviewLanguage = '原文';
      }
      if (core.isSensitiveReply(input) || core.isSensitiveReply(output)) {
        if (!confirm('内容可能涉及付款、退款、密码、验证、金融、法律、医疗、价格或交付承诺。确认只复制到剪贴板，不自动发送？')) return;
      }
      if (!window.zhikeDesktop?.tools) throw new Error('当前环境没有本机剪贴板能力。');
      const copied = await window.zhikeDesktop.tools({ action: 'copy', text: output });
      const copyConfirmed = copied?.copied === true || (copied?.ok === true && Number(copied.length) === output.length);
      if (!copyConfirmed || copied.truncated || (copied.length != null && Number(copied.length) !== output.length)) throw new Error('回复复制不完整，已停止并保留原文。');
      assertContext(context);
      draft.replyOperationId ||= 'ws-reply-' + Date.now().toString(36) + '-' + stableHash(current.id + input + output);
      const saved = await api('/api/ws/replies', {
        method: 'POST',
        body: JSON.stringify({ conversationId: current.id, originalText: input, translatedText: output, status: 'copied', idempotencyKey: draft.replyOperationId }),
      }, context);
      assertContext(context);
      state.replies = [saved, ...state.replies.filter(item => String(item.id) !== String(saved.id))].slice(0, 10);
      draft.replyOperationId = '';
      toast(`回复已完整复制（${output.length} 字），请回到 WS 页面人工发送。`);
    } catch (error) {
      if (contextCurrent(context)) { draft.replyError = error.message; toast(error.message, 'x'); }
    } finally {
      if (contextCurrent(context)) { state.busy.reply = false; render(); }
    }
  }

  async function translateBroadcast() {
    const b = state.broadcast;
    const input = text(b.originalText || $('#wsBroadcastText')?.value);
    if (!input) { toast('请先输入群发原文。', 'x'); return; }
    const context = captureContext('');
    b.loading = true; b.error = '';
    render();
    try {
      const result = await translateText(input, 'send', context);
      assertContext(context);
      b.originalText = input;
      b.translatedText = result.translated;
      b.targetLanguage = result.destination;
      toast('群发译文已生成，原文保持不变。');
    } catch (error) {
      if (contextCurrent(context)) { b.error = `${error.message || '翻译失败'} 原文仍保留。`; toast(b.error, 'x'); }
    } finally {
      if (contextCurrent(context)) { b.loading = false; render(); }
    }
  }

  async function createBroadcastPlan() {
    const b = state.broadcast;
    const recipients = broadcastSelectedRows();
    const originalText = text(b.originalText || $('#wsBroadcastText')?.value);
    const attachments = Array.isArray(b.attachments) ? b.attachments.filter(item => text(item.mediaId || item.id)) : [];
    if (!recipients.length) { toast('请至少选择一个已读的一对一会话；群聊和未读会话不会加入群发。', 'x'); return; }
    if (!originalText && !attachments.length) { toast('请先输入群发原文或添加附件。', 'x'); return; }
    if (!confirm(`将为 ${recipients.length} 个已读一对一会话创建群发计划。创建后仍需在对应会话中逐条确认发送，是否继续？`)) return;
    const context = captureContext('');
    b.loading = true; b.error = '';
    render();
    try {
      let translatedText = text(b.translatedText);
      let targetLanguage = text(b.targetLanguage);
      if (originalText && !translatedText && core.shouldTranslate(state.settings, 'send')) {
        const result = await translateText(originalText, 'send', context);
        translatedText = result.translated;
        targetLanguage = result.destination;
      }
      assertContext(context);
      const payload = {
          accountId: context.accountId,
          conversationIds: recipients.map(item => item.id),
          payloadKind: broadcastPayloadKind(attachments),
          caption: text(b.caption || originalText),
          attachments: attachments.map((item, index) => ({ mediaId: text(item.mediaId || item.id), fileName: text(item.fileName), mimeType: text(item.mimeType), sizeBytes: Number(item.sizeBytes || item.size || 0), orderNo: Number(item.orderNo || index) })),
          originalText,
          translatedText: translatedText || originalText,
          targetLanguage,
          confirm: true,
      };
      payload.idempotencyKey = broadcastIdempotencyKey(payload);
      const result = await api('/api/ws/broadcast', { method: 'POST', body: JSON.stringify(payload) }, context);
      assertContext(context);
      b.originalText = originalText;
      b.translatedText = translatedText || originalText;
      b.targetLanguage = targetLanguage;
      b.plan = result.dispatch || null;
      b.lastBatchId = text(result.dispatch?.batchId);
      toast(result.existed ? '已恢复原群发计划，未重复创建发送记录。' : '群发计划已创建，请按队列逐条确认发送。');
    } catch (error) {
      if (contextCurrent(context)) { b.error = error.message || '群发计划创建失败。'; toast(b.error, 'x'); }
    } finally {
      if (contextCurrent(context)) { b.loading = false; render(); }
    }
  }

  function broadcastDeliveryState(item) {
    const value = text(item?.deliveryState || item?.nativeResult?.deliveryState);
    if (['local_attempted', 'platform_accepted', 'delivered', 'unknown', 'failed'].includes(value)) return value;
    // Historical "sent" without platform evidence must never mean delivered.
    return item?.status === 'queued' ? 'queued' : 'unknown';
  }
  function broadcastCanRetry(item) {
    const delivery = broadcastDeliveryState(item);
    if (['local_attempted', 'platform_accepted', 'delivered', 'unknown'].includes(delivery)) return false;
    if (item?.status === 'queued' && !item?.attemptId) return item.retryAllowed !== false;
    return delivery === 'failed' && item?.retryAllowed === true;
  }
  function broadcastDeliveryLabel(item) {
    const labels = { queued: '待当前会话确认', local_attempted: '本地已尝试 · 平台结果待核实',
      platform_accepted: '平台已接受 · 尚未确认送达', delivered: '已送达',
      unknown: '结果未知 · 已阻止重发', failed: '明确失败 · 未产生发送动作' };
    return labels[broadcastDeliveryState(item)] || labels.unknown;
  }
  async function sendBroadcastItem(element) {
    const b = state.broadcast;
    if (b.loading) return;
    const auditId = text(element?.dataset?.broadcastAuditId);
    const item = broadcastPlanRows().find(row => String(row.id) === auditId);
    if (!item) { toast('发送队列项不存在，请刷新群发计划。', 'x'); return; }
    if (!broadcastCanRetry(item)) { toast('该项已有发送尝试或结果待核实，已阻止重复发送。', 'x'); return; }
    const current = activeConversation();
    if (!current || String(current.id) !== String(item.conversationId) ||
        (item.accountId && String(item.accountId) !== String(state.activeAccountId))) {
      toast('为避免误发，请先在 WS 前台打开该队列对应的会话；知客不会自动切换聊天窗口。', 'x');
      return;
    }
    if (!confirm('确认向“' + text(current.title || current.externalId || current.id) + '”尝试发送？本地点击不代表平台接受或送达，未知结果不会自动重发。')) return;
    const context = captureContext(current.id);
    const mediaItems = Array.isArray(item.attachments) && item.attachments.length ? item.attachments
      : (item.payloadKind && item.payloadKind !== 'text' ? [{ mediaId: item.mediaId, fileName: item.fileName, mimeType: item.mimeType }] : []);
    let attemptId = '', authorizationRequested = false, externalEffectPossible = false, bridgeInFlight = false;
    const outcomes = [];
    const publish = audit => {
      if (!audit || !contextCurrent(context) || state.broadcast !== b) return;
      b.plan = { ...b.plan, items: (b.plan?.items || []).map(row => String(row.id) === auditId ? audit : row) };
    };
    const record = async (deliveryState, extra = {}) => {
      const acknowledged = await api('/api/ws/send', {
        method: 'POST',
        body: JSON.stringify({ accountId: context.accountId, auditId, attemptId,
          status: deliveryState === 'failed' ? 'failed' : 'sending', deliveryState,
          nativeConfirmed: deliveryState === 'local_attempted',
          nativeResult: { deliveryState, dispatchAttempted: externalEffectPossible, items: outcomes }, ...extra }),
      }, context);
      publish(acknowledged?.audit);
      return acknowledged;
    };
    b.loading = true; b.error = '';
    render();
    try {
      authorizationRequested = true;
      const begun = await api('/api/ws/send', {
        method: 'POST', body: JSON.stringify({ accountId: context.accountId, auditId, action: 'begin-attempt' }),
      }, context);
      attemptId = text(begun.attemptId || begun.audit?.attemptId);
      if (!attemptId) throw new Error('发送服务未授权本次尝试；未调用 WS。');
      publish(begun.audit);
      assertContext(context);
      const commands = mediaItems.length ? mediaItems : [null];
      for (const [index, media] of commands.entries()) {
        assertContext(context);
        const local = media && (b.attachments || []).find(candidate => text(candidate.mediaId || candidate.id) === text(media.mediaId || media.id));
        const attachmentId = media ? text(media.id || media.attachmentId) : '';
        bridgeInFlight = true;
        let bridge;
        try { bridge = await wsBridge(media ? 'send-media' : 'send-text', context, media ? {
          confirmed: true, conversationId: current.id, conversationKey: current.externalId || current.id,
          mediaId: text(media.mediaId || media.id), fileName: text(media.fileName || local?.fileName) || 'attachment',
          mimeType: text(media.mimeType || local?.mimeType) || 'application/octet-stream',
          caption: Object.hasOwn(media, 'caption') ? text(media.caption)
            : index === 0 ? text(item.caption || item.originalText || b.originalText) : '',
        } : { confirmed: true, conversationId: current.id, conversationKey: current.externalId || current.id,
          text: text(item.translatedText || item.originalText) }); }
        catch (error) {
          const preflight = error?.deliveryState === 'failed' && error?.dispatchAttempted === false &&
            (error?.notAttempted === true || error?.phase === 'preflight');
          bridgeInFlight = !preflight;
          externalEffectPossible ||= !preflight;
          const deliveryState = preflight ? 'failed' : 'unknown';
          const proof = { ok: false, deliveryState, dispatchAttempted: !preflight,
            ...(preflight ? { notAttempted: true, phase: 'preflight' } : {}) };
          outcomes.push({ attachmentId, mediaId: media ? text(media.mediaId || media.id) : '', deliveryState, result: proof });
          await record(deliveryState, { attachmentId, phase: 'in-progress', nativeResult: proof,
            errorMessage: String(error?.message || '发送结果未知').slice(0, 1000) });
          throw error;
        }
        bridgeInFlight = false;
        const deliveryState = bridge?.ok === false && bridge?.deliveryState === 'failed' && bridge?.dispatchAttempted === false &&
          (bridge?.notAttempted === true || bridge?.phase === 'preflight') ? 'failed'
          : bridge?.ok === true && bridge?.deliveryState === 'local_attempted' && bridge?.dispatchAttempted === true ? 'local_attempted' : 'unknown';
        externalEffectPossible ||= deliveryState !== 'failed';
        outcomes.push({ attachmentId, mediaId: media ? text(media.mediaId || media.id) : '', deliveryState, result: bridge });
        // Persist each attachment before proceeding. Even a late result belongs
        // to the captured account, but must not mutate the new account's UI.
        await record(deliveryState, { attachmentId, phase: 'in-progress', nativeResult: bridge });
        if (deliveryState !== 'local_attempted') {
          const error = new Error(bridge?.error || '本次发送没有可靠的本地尝试确认。');
          error.deliveryState = deliveryState; error.dispatchAttempted = deliveryState !== 'failed';
          throw error;
        }
        assertContext(context);
        if (commands.length > 1 && index < commands.length - 1) await new Promise(resolve => setTimeout(resolve, 350));
      }
      await record('local_attempted', { phase: 'completed' });
      if (contextCurrent(context)) toast('本地已尝试，平台接受与送达尚未确认；不会自动重发。');
    } catch (error) {
      const explicitlyNotDispatched = error?.deliveryState === 'failed' && error?.dispatchAttempted === false;
      const authorizationUnknown = authorizationRequested && !attemptId;
      const deliveryState = !authorizationUnknown && !externalEffectPossible && (explicitlyNotDispatched || !bridgeInFlight) ? 'failed' : 'unknown';
      if (authorizationUnknown) publish({ ...item, status: 'sending', deliveryState: 'unknown', retryAllowed: false });
      if (attemptId) {
        // If acknowledgement fails, the durable prepared intent and this local
        // fallback still prevent a blind retry after uncertain external effects.
        publish({ ...item, status: deliveryState === 'failed' ? 'failed' : 'sending', deliveryState,
          retryAllowed: deliveryState === 'failed', attemptId });
        try { await record(deliveryState, { phase: 'completed', errorMessage: String(error?.message || '发送结果未知').slice(0, 1000),
          ...(deliveryState === 'failed' ? { nativeResult: { ok: false, notAttempted: true, phase: 'preflight', dispatchAttempted: false, deliveryState, items: outcomes } } : {}) }); } catch {}
      }
      if (contextCurrent(context)) {
        b.error = authorizationUnknown ? '发送授权响应未确认，未调用 WS；请刷新计划核对，已阻止重复尝试。'
          : deliveryState === 'unknown' ? '发送结果未知，已阻止重发；请先核实平台记录。' : (error.message || '发送前被拒绝，未产生发送动作。');
        toast(b.error, 'x');
      }
    } finally {
      if (contextCurrent(context) && state.broadcast === b) { b.loading = false; render(); }
    }
  }

  function clearBroadcastPlan() {
    state.broadcast.plan = null;
    state.broadcast.lastBatchId = '';
    state.broadcast.error = '';
    render();
  }

  function assistDrawerBody() {
    return $('#wsAssistDrawerBody');
  }

  function focusAssistDrawerTab(tab, open = true) {
    const nextTab = ASSIST_DRAWER_TABS.has(String(tab)) ? String(tab) : 'ai';
    state.assistDrawerTab = nextTab;
    writeAssistDrawerState('tab', nextTab);
    if (open && !state.assistDrawerOpen) {
      state.assistDrawerOpen = true;
      writeAssistDrawerState('open', true);
      render({ skipNativeResize: true });
    }
    requestAnimationFrame(() => {
      const meta = assistDrawerTabMeta(nextTab);
      const title = $('#wsAssistDrawerTitle');
      const subtitle = $('#wsAssistDrawer .ws-assist-drawer-title span');
      if (title && title.textContent !== meta.title) title.textContent = meta.title;
      if (subtitle && subtitle.textContent !== meta.subtitle) subtitle.textContent = meta.subtitle;
      const body = assistDrawerBody();
      const node = body?.querySelector(`[data-assist-section="${nextTab}"]`);
      if (body && node) {
        const bodyRect = body.getBoundingClientRect?.();
        const nodeRect = node.getBoundingClientRect?.();
        const relativeTop = bodyRect && nodeRect
          ? nodeRect.top - bodyRect.top + Number(body.scrollTop || 0)
          : Number(node.offsetTop || 0);
        const targetTop = relativeTop - 8;
        body.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
      $$('.ws-assist-tab').forEach(button => {
        const active = button.dataset.assistDrawerTab === nextTab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    });
  }

  function openAssistDrawer(tab = state.assistDrawerTab, returnFocus = null) {
    const nextTab = ASSIST_DRAWER_TABS.has(String(tab)) ? String(tab) : 'ai';
    if (returnFocus) assistDrawerReturnFocus = returnFocus;
    state.assistDrawerTab = nextTab;
    state.assistDrawerOpen = true;
    if (Number(window.innerWidth || 0) > 0 && Number(window.innerWidth) <= 900) state.mobilePanel = 'right';
    writeAssistDrawerState('tab', nextTab);
    writeAssistDrawerState('open', true);
    render({ skipNativeResize: true });
    requestAnimationFrame(() => {
      $('#wsAssistDrawerClose')?.focus?.();
      focusAssistDrawerTab(nextTab, false);
    });
  }

  function closeAssistDrawer() {
    state.assistDrawerOpen = false;
    writeAssistDrawerState('open', false);
    render({ skipNativeResize: true });
    requestAnimationFrame(() => {
      const target = assistDrawerReturnFocus?.isConnected ? assistDrawerReturnFocus : $('.ws-assist-launcher');
      target?.focus?.();
      assistDrawerReturnFocus = null;
    });
  }

  function handleAssistDrawerResizeStart(event) {
    const handle = event.target?.closest?.('[data-ws-action="assist-drawer-handle"]');
    const drawer = $('#wsAssistDrawer');
    const layout = $('.ws-layout');
    if (!handle || !drawer || !layout || !state.assistDrawerOpen) return;
    assistDrawerResize = {
      pointerId: event.pointerId,
      startX: Number(event.clientX || 0),
      startWidth: clampAssistDrawerWidth(state.assistDrawerWidth),
      drawer,
      layout,
      handle,
    };
    handle.setPointerCapture?.(event.pointerId);
    bindAssistPointerListeners();
    event.preventDefault();
    event.stopPropagation();
  }

  function handleAssistDrawerResizeMove(event) {
    const resize = assistDrawerResize;
    if (!resize || (resize.pointerId != null && event.pointerId !== resize.pointerId)) return;
    const delta = resize.startX - Number(event.clientX || 0);
    const width = Math.min(assistDrawerColumnWidth(resize.layout), clampAssistDrawerWidth(resize.startWidth + delta));
    state.assistDrawerWidth = width;
    resize.drawer.style.setProperty('--ws-assist-drawer-width', `${width}px`);
    resize.layout.style.setProperty('--ws-assist-column-width', `${width}px`);
    resize.layout.style.setProperty('--ws-assist-drawer-width', `${width}px`);
    event.preventDefault();
  }

  function handleAssistDrawerResizeEnd(event) {
    const resize = assistDrawerResize;
    if (!resize || (resize.pointerId != null && event.pointerId != null && event.pointerId !== resize.pointerId)) return;
    writeAssistDrawerState('width', state.assistDrawerWidth);
    resize.handle?.releasePointerCapture?.(resize.pointerId);
    assistDrawerResize = null;
    unbindAssistPointerListeners();
  }

  function assistDrawerMoveLimit() {
    return Math.min(64, Math.max(0, Number(window.innerHeight || 900) - 180));
  }

  function handleAssistDrawerMoveStart(event) {
    const header = event.target?.closest?.('[data-assist-drawer-drag]');
    const drawer = $('#wsAssistDrawer');
    if (!header || !drawer || !state.assistDrawerOpen || Number(window.innerWidth || 0) <= 900) return;
    // Buttons retain their click behavior; only the empty header surface moves
    // the drawer. Horizontal movement stays locked to the page column.
    if (event.target?.closest?.('button, input, select, textarea, a')) return;
    const offset = normalizeAssistDrawerOffset(state.assistDrawerOffset);
    assistDrawerMove = {
      pointerId: event.pointerId,
      startY: Number(event.clientY || 0),
      startOffsetY: offset.y,
      drawer,
      header,
    };
    header.setPointerCapture?.(event.pointerId);
    bindAssistPointerListeners();
    event.preventDefault();
    event.stopPropagation();
  }

  function handleAssistDrawerMove(event) {
    const move = assistDrawerMove;
    if (!move || (move.pointerId != null && event.pointerId !== move.pointerId)) return;
    const delta = Number(event.clientY || 0) - move.startY;
    const limit = assistDrawerMoveLimit();
    const y = Math.max(-limit, Math.min(limit, Math.round(move.startOffsetY + delta)));
    state.assistDrawerOffset = { x: 0, y };
    move.drawer.style.setProperty('--ws-assist-drawer-offset-x', '0px');
    move.drawer.style.setProperty('--ws-assist-drawer-offset-y', `${y}px`);
    event.preventDefault();
  }

  function handleAssistDrawerMoveEnd(event) {
    const move = assistDrawerMove;
    if (!move || (move.pointerId != null && event.pointerId != null && event.pointerId !== move.pointerId)) return;
    writeAssistDrawerState('offset', state.assistDrawerOffset);
    move.header?.releasePointerCapture?.(move.pointerId);
    assistDrawerMove = null;
    unbindAssistPointerListeners();
  }

  async function retryFailedTranslations() {
    const failed = state.messages.filter(item => !messageContentCleared(item) && (item.translationStatus === 'failed' || item.translationError));
    for (const message of failed) await translateMessage(message.id);
  }
  async function copyGroupDiscoveryReport() {
    const report = groupDiscoveryReport();
    if (!report || typeof window.zhikeDesktop?.tools !== 'function') return;
    const context = groupMonitorContext();
    const discovery = displayedGroupDiscovery();
    const output = [`WhatsApp 群组${report.name}`, ...report.lines.map(([label, value]) => `${label} · ${value}`)].join('\n');
    let copied;
    try { copied = await window.zhikeDesktop.tools({ action: 'copy', text: output }); } catch {}
    if (!contextCurrent(context) || displayedGroupDiscovery() !== discovery || JSON.stringify(groupDiscoveryReport()) !== JSON.stringify(report)) return;
    if (copied?.copied === true && copied.truncated !== true && (copied.length == null || Number(copied.length) === output.length)) toast(`${report.name}已复制`);
    else toast(`无法复制${report.name}。可直接选择报告中的文字。`, 'x');
  }
  async function handleAction(action, element) {
    if (['result-task-refresh','result-task-prev','result-task-next','result-task-pause','result-task-stop'].includes(action)) {
      const ctx = resultContext('tasks');
      if (!ctx || !contextCurrent(ctx)) return;
      const page = wsWorkspacePageState('collection',ctx.accountId);
      if (action.endsWith('pause') || action.endsWith('stop')) {
        const run = page.taskData?.run;
        if (run?.accountId !== ctx.accountId) return;
        await updateCollectionRun(action.endsWith('pause') ? 'paused' : 'stopped',ctx,run);
        if (!contextCurrent(ctx)) return;
      }
      const delta = action.endsWith('prev') ? -1 : action.endsWith('next') ? 1 : 0;
      return loadResultTasks(ctx,Math.max(1,(page.taskData?.history?.page || 1)+delta));
    }
    if (action === 'ordinary-chat-import') {
      const context=resultContext('tools');
      if (!context || !contextCurrent(context)) return;
      const call=async input=>{
        assertContext(context);
        const result=await api('/api/ws/ordinary-chat-import',{method:'POST',body:JSON.stringify(input)},context);
        assertContext(context);
        return result;
      };
      window.ZhikeCollectionOverview.openChatImport(call,()=>{
        void refreshAllResults();
        if (contextCurrent(context)) void handleAction('ordinary-history-status',element);
      });
      return;
    }
    if (action === 'ordinary-history-start' || action === 'ordinary-history-status') {
      const context = resultContext('tools');
      if (!context || !contextCurrent(context)) return;
      const account = resultAccount('tools');
      const page = wsWorkspacePageState('collection',context.accountId);
      const start = action === 'ordinary-history-start';
      if (start && page.bindingPending) return;
      if (!start && page.bindingPending === context.generation + 1) return;
      if (start) page.bindingPending = context.generation + 1;
      const request = page.bindingRequest = (page.bindingRequest || 0) + 1;
      const phone = document.querySelector('[data-ordinary-history-phone]')?.value.trim();
      try {
        if (start) {
          const name = document.querySelector('[data-ordinary-assistant]')?.value.trim();
          if (!name || /^(?:普通\s*WS|默认账号|默认 WS)(?:\s*\d+)?$/i.test(name)) throw new Error('请填写负责这个账号的助理姓名');
          if (!/^\+?[1-9]\d{6,14}$/.test(phone || '')) throw new Error('请输入含国家码的当前账号号码');
          if (name !== account.displayName) {
            const result = await api('/api/ws/accounts/'+encodeURIComponent(context.accountId),{method:'PATCH',body:JSON.stringify({displayName:name})},context);
            assertContext(context);
            account.displayName = result.account.displayName;
          }
        }
        const previous=page.ordinaryLink?.accountId===context.accountId ? page.ordinaryLink : null;
        const includeStored=start || Boolean(element) || !previous?.stored || Date.now()-(page.storedCheckedAt || 0)>=60000;
        const result = await api('/api/ws/ordinary-history'+(includeStored?'?includeStored=1':''),start ? {method:'POST',body:JSON.stringify({phone})} : {},context);
        assertContext(context);
        if (page.bindingRequest !== request) return;
        page.ordinaryLink = {accountId:context.accountId,...result,historyBoundaries:result.historyBoundaries || previous?.historyBoundaries,stored:result.stored || previous?.stored,
          filing:includeStored ? result.filing : previous?.filing};
        if(result.stored) page.storedCheckedAt=Date.now();
        else if(result.count!==previous?.count) page.storedCheckedAt=0;
      } catch (error) {
        if (!contextCurrent(context) || page.bindingRequest !== request) return;
        page.ordinaryLink = {accountId:context.accountId,message:error.message};
      } finally {
        if (start) page.bindingPending = false;
      }
      if (ownsWorkspace() && contextCurrent(context) && state.wsWorkspaceView === 'collection') {
        render({skipNativeResize:true});
        clearTimeout(page.ordinaryTimer);
        if (page.ordinaryLink.active) page.ordinaryTimer = setTimeout(() => {
          if (ownsWorkspace() && contextCurrent(context) && state.wsWorkspaceView === 'collection') void handleAction('ordinary-history-status');
        },page.ordinaryLink.syncedAt ? 15000 : 2500);
      }
      return;
    }
    if (action === 'return-zhike') { (document.querySelector('[data-workspace-target="main"]') || document.querySelector('.nav-item[data-view="home"]'))?.click(); return; }
    if (action === 'paired-history-start' || action === 'paired-history-status') {
      const context=resultContext('tasks');
      if (!context || !contextCurrent(context)) return;
      const page=wsWorkspacePageState('collection',context.accountId);
      try {
        const init=action.endsWith('start') ? {method:'POST',body:JSON.stringify({confirmedRead:true})} : {};
        const receipt=await api('/api/ws/paired-history',init,context);
        assertContext(context);
        if(action.endsWith('start')) page.historyPollUntil=Date.now()+90000;
        if(receipt.terminal || receipt.atHistoryStart || receipt.phase==='连接已关闭 401') page.historyPollUntil=0;
        const phase=receipt.closeCode===401 || receipt.phase==='连接已关闭 401' ? '单条验收设备登录已失效（401）' : receipt.phase;
        page.historyReceipt=[phase,receipt.loginSuffix && '设备尾号 '+receipt.loginSuffix,receipt.peerSuffix && '对端尾号 '+receipt.peerSuffix,
          receipt.pages!=null && '历史页 '+receipt.pages,receipt.stored!=null && '首次入库新增 '+receipt.stored,
          receipt.replayedRecords>0 && '重放 '+receipt.replayedRecords+' 条，新增 '+receipt.replayInserted].filter(Boolean).join(' · ');
      } catch(error){if(contextCurrent(context))page.historyReceipt=error.message;}
      if(contextCurrent(context)){
        render({skipNativeResize:true});
        clearTimeout(page.historyPollTimer);
        if(page.historyPollUntil>Date.now() && !page.historyReceipt?.includes('手机已报告历史起点')) {
          page.historyPollTimer=setTimeout(()=>{
            if(contextCurrent(context)&&ownsWorkspace()&&state.wsWorkspaceView==='collection')void handleAction('paired-history-status');
          },2500);
        }
      }
      return;
    }
    if(action.startsWith('designated-reading-')){
      if(!monitorWorkspace||state.wsWorkspaceView!=='group-reading')return;
      const page=wsWorkspacePageState('group-reading');
      if(page.readingGroup!==element.dataset.groupId)return;
      const key=document.querySelector('[data-designated-message]')?.value||'';
      const ops={'designated-reading-list':'readingList','designated-reading-report':'readingReport','designated-reading-start':'readingStart','designated-reading-stop':'readingStop'};
      if(!ops[action])return;
      if(action!=='designated-reading-list'&&!key){toast('请先选择群消息');return;}
      await readDesignated(page,ops[action],key);return;
    }
    if (action === 'linked-directory-start' || action === 'linked-directory-pause') {
      const context = groupMonitorContext(), monitor = state.groupMonitor;
      const phone = document.querySelector('[data-directory-phone]')?.value.trim() || '';
      element.disabled = true;
      try {
        const link = await api('/api/ws/linked-directory', {method:'POST', body:JSON.stringify({action:action.endsWith('start') ? 'start' : 'pause', phone})}, context);
        assertContext(context);
        monitor.linkedDirectory = link;
      } catch (error) {
        if (contextCurrent(context)) monitor.linkedDirectory = {...monitor.linkedDirectory, message:error.message};
      }
      if (contextCurrent(context)) {
        render({skipNativeResize:true});
        if (monitor.linkedDirectory?.active) setTimeout(() => {
          if (contextCurrent(context)) void loadGroupMonitor({silent:true, catalogOnly:true});
        }, 1800);
      }
      return;
    }
    if (action === 's5-update') return openS5Update();
    if (action === 'group-discovery-copy-structure') return copyGroupDiscoveryReport();
    if (action.startsWith('business-')) {
      const view = String(element?.dataset?.businessView || state.wsWorkspaceView);
      if (view !== state.wsWorkspaceView || !['contacts', 'logs', 'members', 'crm', 'tasks'].includes(view)) return;
      const page = wsWorkspacePageState(view);
      if (action === 'business-open-profile' && ['contacts', 'crm'].includes(view)) {
        const context = captureContext('');
        const id = String(element?.dataset?.recordId || '');
        const displayed = view === 'contacts' && businessPages.directoryState(page).rows.find(row => row.id === id);
        const expected = view === 'crm' ? id : displayed?.crmLinkStatus === 'linked' ? displayed.customerId : '';
        if (!expected) return;
        const query = new URLSearchParams({accountId:context.accountId, pageSize:'1', [view === 'crm' ? 'customerId' : 'id']:id});
        const request = page.profileRequest = (page.profileRequest || 0) + 1;
        const current = () => ownsWorkspace() && contextCurrent(context) && state.wsWorkspaceView === view && page.profileRequest === request;
        try {
          const result = await api('/api/ws/workspace/contacts?' + query, {}, context);
          if (!current()) return;
          const row = result.rows?.[0];
          const target = row?.crmLinkStatus === 'linked' ? row.customerId : '';
          if (result.accountId !== context.accountId || target !== expected) return toast('客户关联已更新，请刷新通讯录。');
          const host = getHost();
          const refreshed = await host.refreshState();
          if (!current()) return;
          if (refreshed === null) return toast('客户资料正在保存，请稍后再打开。');
          const customer = host.state.customers.find(item => !item.deleted && String(item.id) === target);
          if (!customer) return toast('客户档案已变更，请刷新通讯录。');
          window.ZhikeWorkspaceShell.openCustomerProfile(customer);
        } catch (error) { if (current()) toast(error.message || '读取客户档案失败'); }
        return;
      }
      if (action === 'business-detail') {
        const id = String(element?.dataset?.recordId || ''); page.detailId = page.detailId === id ? '' : id;
        render({ skipNativeResize: true });
        if (page.detailId && (Number(window.innerWidth || 0) < 1440 || !['contacts', 'logs'].includes(view))) document.querySelector(`[data-ws-workspace-page="${view}"] [data-ws-business-selected-detail]`)?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
        return;
      }
      if (action === 'business-detail-close') { page.detailId = ''; render({ skipNativeResize: true }); return; }
      if (action === 'business-reset') { page.filter = ''; page.businessFilters = {}; page.page = 1; page.detailId = ''; return refreshWorkspacePage({reconcileContacts:false}); }
      if (action === 'business-search') { page.page = 1; page.detailId = ''; return refreshWorkspacePage({reconcileContacts:false}); }
      if (action === 'business-page') {
        page.page = Math.max(1, page.page + (Number(element?.dataset?.pageDelta) > 0 ? 1 : -1)); page.detailId = '';
        if (view === 'contacts' || view === 'logs') return refreshWorkspacePage({reconcileContacts:false});
        render({ skipNativeResize: true }); return;
      }
      return;
    }
    if (action === 'collection-history') {
      await pauseVisibleIncrementalCapture();
      wsWorkspacePageState().scrollTop = Number(document.querySelector('[data-ws-workspace-page]')?.scrollTop || 0);
      pendingVisibleSelection = null;
      state.wsWorkspaceView = 'logs';
      const page = wsWorkspacePageState('logs'); page.businessFilters = { category: 'snapshot', sourceType: 'ws_collection_runs' }; page.page = 1; page.detailId = '';
      writeWsWorkspaceState('logs', state.wsWorkspaceNavCollapsed); render();
      return refreshWorkspacePage();
    }
    if (COLLECTOR_SESSION_ACTIONS.has(action)) return collectorAction(action, element?.dataset?.wsCollectorIntent);
    if (action === 'retry-network-probe' || (action === 'probe' && state.networkStatus === 'unverified')) return probeRecoveredNetwork();
    const connectionCommand = action === 'login' ? 'open' : action;
    const opensForeground = FOREGROUND_PRESENTATION_ACTIONS.has(connectionCommand);
    if (opensForeground || connectionCommand === 'close' || connectionCommand === 'probe') {
      if (monitorWorkspace) return;
      if (opensForeground && state.wsWorkspaceView !== 'chat') {
        state.wsWorkspaceView = 'chat';
        writeWsWorkspaceState(state.wsWorkspaceView, state.wsWorkspaceNavCollapsed);
        render({ skipNativeResize: true });
      }
      return connectionAction(connectionCommand);
    }
    if (action === 'login-new-number') return loginNewNumber();
    if (action === 'cancel-new-number') { newNumberLogin = null; render(); return; }
    if (action === 'create-account') { newNumberLogin = null; return openAccountForm(); }
    if (action === 'change-account-purpose') return changeSelectedAccountPurpose();
    if (action === 'submit-account') return createAccount();
    if (action === 'cancel-account') return cancelAccountForm();
    if (action === 'remove-login-page') {
      const id = element?.dataset?.accountId;
      const account = state.accounts.find(item=>String(item.id)===id && accountPurpose(item)===modulePurpose);
      if (!account || state.accountBusy || state.accountPurposeBusy || state.accountsLoading) return;
      if (!window.confirm(`删除「${accountDisplayName(account)}」的本机登录页？将关闭该账号的前台窗口并停止后台采集。客户档案和已保存记录会保留。`)) return;
      state.accountBusy = true;
      try {
        await api('/api/ws/accounts/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({enabled:false,status:'未连接'})},{accountId:id});
        await loadAccounts();
        if (state.accounts.some(item=>String(item.id)===id)) throw new Error('账号已停用，请刷新账号列表。');
        toast('登录页已删除');
      } catch(error) { toast(error.message || '删除登录页失败','x'); }
      finally { state.accountBusy=false; render(); }
      return;
    }
    if (action === 'switch-account') return switchAccount(element?.dataset?.accountId);
    if (action === 'capture-selection') return captureSelection();
    if (action === 'toggle-capture') { state.captureCollapsed = !state.captureCollapsed; writePanelCollapsed('capture', state.captureCollapsed); render(); return; }
    if (action === 'toggle-messages') { state.messageCollapsed = !state.messageCollapsed; writePanelCollapsed('messages', state.messageCollapsed); render(); return; }
    if (action === 'toggle-local-panels') { state.localPanelsCollapsed = !state.localPanelsCollapsed; state.manualToolsVisible = !state.localPanelsCollapsed; writePanelCollapsed('local-panels', state.localPanelsCollapsed); render(); return; }
    if (action === 'toggle-workspace-nav') { state.wsWorkspaceNavCollapsed = !state.wsWorkspaceNavCollapsed; writeWsWorkspaceState(state.wsWorkspaceView, state.wsWorkspaceNavCollapsed); render(); return; }
    if (action.startsWith('group-reading-')) return groupReading?.run(action.slice('group-reading-'.length));
    if (action.startsWith('group-directory-')) {
      if (state.wsWorkspaceView !== 'groups') return;
      const page = groupDirectoryState();
      if (action === 'group-directory-verify') return discoverMonitorGroups({ verify: true });
      if (action === 'group-directory-members') {
        const groupJid = element.dataset.groupId, context = groupMonitorContext();
        if (page.detailGroupId !== groupJid) return;
        const snapshot = page.memberSnapshot = {groupJid, context, pending:true, message:'正在读取群成员…'};
        render({skipNativeResize:true});
        try {
          const result = await api('/api/ws/linked-directory', {method:'POST', body:JSON.stringify({action:'members', groupJid})}, context);
          assertContext(context);
          snapshot.members = result.members;
          snapshot.message = `本次识别 ${result.members.length} 个成员标识` + (result.unrecognized ? `，另有 ${result.unrecognized} 条身份待确认` : '');
        } catch (error) { snapshot.message = error.message; }
        snapshot.pending = false;
        if (contextCurrent(context) && page.memberSnapshot === snapshot && state.wsWorkspaceView === 'groups') render({skipNativeResize:true});
        return;
      }
      if (['group-directory-enable', 'group-directory-disable', 'group-directory-save-alias'].includes(action)) return changeGroupDirectory(action.slice('group-directory-'.length), text(element?.dataset?.groupId));
      if (action === 'group-directory-detail') {
        page.memberSnapshot = null;
        page.memberRequest = null;
        page.detailGroupId = page.detailGroupId === element?.dataset?.groupId ? '' : String(element?.dataset?.groupId || '');
        if (page.aliasDraft?.groupJid !== page.detailGroupId) page.aliasDraft = null;
      }
      else if (action === 'group-directory-clear') { page.selectedGroupIds = []; page.showSelectedOnly = false; }
      else if (action === 'group-directory-selected') { page.showSelectedOnly = !page.showSelectedOnly; page.page = 1; }
      else if (action === 'group-directory-copy') {
        const selected = new Set(page.selectedGroupIds);
        const ids = groupDirectoryRows().filter(row => selected.has(row.directoryId)).map(row => row.directoryId);
        if (!ids.length) return;
        if (!window.zhikeDesktop?.tools) throw new Error('当前环境没有本机剪贴板能力。');
        const context = captureContext(''), output = ids.join('\n');
        const copied = await window.zhikeDesktop.tools({ action: 'copy', text: output });
        assertContext(context);
        if (copied?.copied !== true || copied.truncated === true || (copied.length != null && Number(copied.length) !== output.length)) throw new Error('群组标识复制失败，请重试。');
        toast(`已复制 ${ids.length} 个群组标识`);
        return;
      } else return;
      render({ skipNativeResize: true });
      if (action === 'group-directory-detail') { void readAutomaticMembers(); return groupReading?.open(); }
      return;
    }
    if (action === 'open-local-tools') {
      wsWorkspacePageState().scrollTop = Number(document.querySelector('[data-ws-workspace-page]')?.scrollTop || 0);
      state.wsWorkspaceView = 'chat';
      state.manualToolsVisible = true;
      state.localPanelsCollapsed = false;
      state.captureCollapsed = false;
      writeWsWorkspaceState('chat', state.wsWorkspaceNavCollapsed);
      render();
      return;
    }
    if (action === 'collector-panel') {
      const panel = element?.dataset?.collectorPanel;
      if (monitorWorkspace || state.wsWorkspaceView !== 'collection' || !['login', 'results'].includes(panel)) return;
      const page = wsWorkspacePageState('collection');
      page.panel = panel;
      if (panel === 'results') void refreshAllResults();
      else { clearTimeout(allResults.timer); allResults.timer = null; }
      page.scrollTop = 0;
      render();
      return;
    }
    if (action === 'refresh-workspace-page') return viewingAllResults() ? refreshAllResults() : refreshWorkspacePage();
    if (action === 'workspace-list-page') {
      const view = String(element?.dataset?.listView || '');
      if (view !== state.wsWorkspaceView) return;
      const page = wsWorkspacePageState(view);
      page.page = Math.max(1, page.page + (Number(element.dataset.pageDelta) > 0 ? 1 : -1));
      render({ skipNativeResize: true });
      return;
    }
    if (action === 'toggle-login-layout') { state.loginLayoutExpanded = !state.loginLayoutExpanded; render(); return; }
    if (action === 'toggle-left') { state.leftCollapsed = !state.leftCollapsed; writePanelCollapsed('left', state.leftCollapsed); render(); return; }
    if (action === 'toggle-right') {
      assistDrawerReturnFocus = element || $('.ws-heading-collapse[data-ws-action="toggle-right"]');
      if (state.assistDrawerOpen) closeAssistDrawer();
      else openAssistDrawer(state.assistDrawerTab, assistDrawerReturnFocus);
      return;
    }
    if (action === 'open-assist-drawer') { openAssistDrawer(state.assistDrawerTab, element); return; }
    if (action === 'close-assist-drawer' || action === 'assist-backdrop') { closeAssistDrawer(); return; }
    if (action === 'focus-assist') {
      if (state.wsWorkspaceView !== 'chat') {
        wsWorkspacePageState().scrollTop = Number(document.querySelector('[data-ws-workspace-page]')?.scrollTop || 0);
        state.wsWorkspaceView = 'chat';
        writeWsWorkspaceState('chat', state.wsWorkspaceNavCollapsed);
      }
      state.assistDrawerOpen = true;
      openAssistDrawer(element?.dataset?.assistTarget || 'ai', element);
      queueResizeWsView();
      return;
    }
    if (action === 'mobile-left' || action === 'mobile-center' || action === 'mobile-right') { state.mobilePanel = action.slice(7); render(); return; }
    if (action === 'new-conversation') { state.mobilePanel = 'left'; render(); requestAnimationFrame(() => $('#wsConversationExternalId')?.focus()); return; }
    if (action === 'next-conversations' || action === 'previous-conversations') {
      const delta = action === 'next-conversations' ? CONVERSATION_RENDER_BATCH : -CONVERSATION_RENDER_BATCH;
      state.conversationWindowStart = Math.max(0, state.conversationWindowStart + delta);
      const list = $('.ws-session-list');
      if (list) { list.innerHTML = renderConversationList(); list.scrollTop = 0; }
      return;
    }
    if (action === 'create-conversation') return createConversation();
    if (action === 'create-collection-run') return createCollectionRun();
    if (action === 'pause-collection') return updateCollectionRun('paused');
    if (action === 'resume-collection') return updateCollectionRun('running');
    if (action === 'stop-collection') return updateCollectionRun('stopped');
    if (action === 'resume-collection-checkpoint') return resumeCollectionFromCheckpoint();
    if (action.startsWith('group-exclusions-')) return groupExclusionAction(action.slice('group-exclusions-'.length), element);
    if (action === 'group-monitor-discover') return discoverMonitorGroups();
    if (action.startsWith('group-monitor-') && (!isGroupMonitorAccount() || state.wsWorkspaceView !== 'group-monitor')) return;
    if (action === 'group-monitor-create') return createGroupMonitor();
    if (action === 'group-monitor-refresh') { if (!state.groupMonitor.busy) return loadGroupMonitor(); return; }
    if (action === 'group-monitor-add-target') return addGroupMonitorTarget();
    if (action === 'group-monitor-add-selected') return addSelectedGroupMonitorTarget();
    if (action === 'group-monitor-toggle') return toggleGroupMonitor(element?.dataset?.enabled !== 'true');
    if (action === 'group-monitor-target-toggle') return toggleGroupMonitorTarget(element);
    if (action === 'group-monitor-resolve') return resolveGroupMonitorEvent(element, 'resolve');
    if (action === 'group-monitor-ignore') return resolveGroupMonitorEvent(element, 'ignore');
    if (action === 'broadcast-select-all') { state.broadcast.selectedIds = new Set(broadcastCandidates().map(item => String(item.id))); render(); return; }
    if (action === 'broadcast-clear-selection') { state.broadcast.selectedIds.clear(); render(); return; }
    if (action === 'pick-broadcast-files') { $('#wsBroadcastFiles')?.click?.(); return; }
    if (action === 'remove-broadcast-attachment') { removeBroadcastAttachment(element?.dataset?.attachmentId); return; }
    if (action === 'translate-broadcast') return translateBroadcast();
    if (action === 'create-broadcast-plan') return createBroadcastPlan();
    if (action === 'send-broadcast-item') return sendBroadcastItem(element);
    if (action === 'clear-broadcast-plan') return clearBroadcastPlan();
    if (action === 'export-all') return exportAllWsData();
    if (action === 'discover-conversations') return discoverConversations();
    if (action === 'collect-all-read') return collectAllReadConversations();
    if (action === 'start-visible-incremental') return startVisibleIncrementalCapture();
    if (action === 'pause-visible-incremental') return pauseVisibleIncrementalCapture();
    if (action === 'capture-visible-messages') return captureVisibleMessages();
    if (action === 'done-followup-alert') return updateFollowupAlert(element, 'done');
    if (action === 'snooze-followup-alert') return updateFollowupAlert(element, 'snoozed');
    if (action === 'dismiss-followup-alert') return updateFollowupAlert(element, 'dismissed');
    if (action === 'refresh-hot-profile') return loadHotProfile();
    if (action === 'confirm-hot-profile') return saveHotProfileFact(element, false);
    if (action === 'lock-hot-profile') return saveHotProfileFact(element, element?.dataset?.locked !== 'true');
    if (action === 'save-hot-profile-color') return saveHotProfileColor();
    if (action === 'open-followup-alert' || action === 'select-conversation') {
      await pauseVisibleIncrementalCapture();
      pendingVisibleSelection = null;
      state.mobilePanel = 'center';
      state.conversationSelectionManual = true;
      return loadConversationData(element.dataset.id);
    }
    if (action === 'clear-capture') { const draft = currentDraft(); draft.captureText = ''; draft.captureSenderDirections = {}; draft.captureImport = null; render(); return; }
    if (action === 'import-visible') return importVisible();
    if (action === 'translate-message') return translateMessage(element.dataset.id);
    if (action === 'retry-failed') return retryFailedTranslations();
    if (action === 'resume-ai-queue') { state.aiBackgroundError = ''; render(); return scheduleAiQueuePump(captureContext(''), { explicit: true }); }
    if (action === 'open-home' || action === 'open-tasks') {
      const route = action === 'open-home' ? 'home' : 'operations';
      document.querySelector(`.nav-item[data-view="${route}"]`)?.click();
      return;
    }
    if (action === 'analyze') return analyzeConversation();
    if (action === 'approve-analysis-crm') return approveAnalysisForCrm();
    if (action === 'use-ai-reply') return useAiReply();
    if (action === 'save-customer') return saveCustomerTo();
    if (action === 'save-followup') return saveFollowup();
    if (action === 'translate-reply') return translateReply();
    if (action === 'copy-reply') return copyReply();
    if (action === 'retry-load') return loadConversations();
  }
  function applyTranslationMode(value) {
    if (value === 'off') state.settings.enabled = false;
    else {
      state.settings.enabled = true;
      state.settings.receive = value === 'both' || value === 'receive';
      state.settings.send = value === 'both' || value === 'send';
    }
  }
  function applyControlChange(target) {
    if (target.matches('#wsGroupExclusionFile')) {
      const file = target.files?.[0];
      target.value = '';
      void previewGroupExclusions(file);
      return;
    }
    if (target.matches('[data-ws-group-reading-message]')) { groupReading?.select(target.value); return; }
    if (target.matches('[data-ws-business-account]')) {
      const view = state.wsWorkspaceView;
      void switchAccount(target.value).then(switched => { if (switched && state.wsWorkspaceView === view) return refreshWorkspacePage(); });
      return;
    }
    if (target.matches('[data-ws-business-filter]')) {
      if (!['contacts', 'logs'].includes(state.wsWorkspaceView)) return;
      const key = String(target.dataset.wsBusinessFilter || '');
      if (!['duplicate', 'category', 'type', 'sourceType', 'outcome', 'from', 'to', 'jobId', 'objectId'].includes(key)) return;
      const page = wsWorkspacePageState(); page.businessFilters ||= {};
      if (key === 'category' && page.businessFilters.category !== target.value) { page.businessFilters.type = ''; page.businessFilters.outcome = ''; page.businessFilters.sourceType = ''; }
      page.businessFilters[key] = String(target.value || '').slice(0, 200);
      return;
    }
    if (target.matches('[data-ws-member-group]')) { const page = wsWorkspacePageState('members'); page.groupFilter = String(target.value || 'all'); page.page = 1; page.detailId = ''; render({ skipNativeResize: true }); return; }
    if (applyGroupDirectoryControl(target)) return;
    if (target.matches('[data-ws-workspace-status]')) { applyWorkspaceListFilter(target); return; }
    if (target.matches('#wsBroadcastFiles')) { void addBroadcastFiles(target.files); return; }
    if (target.matches('[data-ws-broadcast-select]')) {
      const id = String(target.dataset.wsBroadcastSelect || '');
      if (id) {
        if (target.checked) state.broadcast.selectedIds.add(id);
        else state.broadcast.selectedIds.delete(id);
        render();
      }
      return;
    }
    if (target.matches('#wsBroadcastLanguage')) { state.broadcast.targetLanguage = text(target.value); render(); return; }
    if (target.matches('#wsExportIncludeMedia')) { state.export.includeMedia = target.checked; return; }
    if (target.matches('[data-ws-import-sender]')) { const draft = currentDraft(); draft.captureSenderDirections = { ...draft.captureSenderDirections, [target.dataset.wsImportSender]: target.value }; render(); return; }
    if (target.matches('#wsCaptureDirection')) { state.captureDirection = target.value === 'send' ? 'send' : 'receive'; render(); return; }
    if (target.matches('#wsTopTranslationMode')) applyTranslationMode(target.value);
    if (target.matches('#wsTopTranslateEnabled, #wsTranslateEnabled')) state.settings.enabled = target.checked;
    if (target.matches('#wsReceiveEnabled')) state.settings.receive = target.checked;
    if (target.matches('#wsSendEnabled')) state.settings.send = target.checked;
    if (target.matches('#wsShowOriginal')) state.settings.showOriginal = target.checked;
    if (target.matches('#wsTargetLanguage')) state.settings.targetLanguage = target.value;
    if (target.matches('#wsSendLanguage')) state.settings.sendLanguage = target.value;
    if (target.matches('#wsAiEnabled')) {
      state.aiEnabled = target.checked;
      if (state.aiEnabled) {
        state.aiBackgroundError = '';
        scheduleAiQueuePump(captureContext(''));
      } else {
        state.aiBackgroundError = '';
        void cancelAllAiWork();
      }
    }
    if (target.matches('#wsGroupMonitorPicker')) {
      state.groupMonitor.draftSelectedJid = text(target.value);
      const add = $('[data-ws-action="group-monitor-add-selected"]');
      if (add) add.disabled = !state.groupMonitor.draftSelectedJid || state.groupMonitor.busy || state.groupMonitor.loading || !collectionReady('groupMonitoring');
      return;
    }
    if (target.matches('#wsGroupMonitorStatusFilter')) {
      state.groupMonitor.statusFilter = text(target.value) || 'all';
      void loadGroupMonitor({ silent: true });
      return;
    }
    if (target.matches('[data-hot-profile-color]')) { state.hotProfileColorDraft = target.value; return; }
    if (target.matches('#wsTopTranslationMode, #wsTopTranslateEnabled, #wsTranslateEnabled, #wsReceiveEnabled, #wsSendEnabled, #wsShowOriginal, #wsTargetLanguage, #wsSendLanguage, #wsAiEnabled')) {
      state.settings = core.normalizeTranslationSettings(state.settings);
      state.translationStatus = state.settings.enabled ? core.translationMode(state.settings) + ' · 正在保存设置' : '翻译已关闭 · 手动翻译仍可用';
      queueSaveSettings();
      render();
    }
  }
  function applyInput(target) {
    const exclusionField = target.dataset?.groupExclusionField;
    if (['phone', 'name', 'note'].includes(exclusionField)) { state.groupExclusions.drafts[exclusionField] = target.value; return; }
    if (target.dataset?.wsGroupAlias != null && state.wsWorkspaceView === 'groups') {
      const page = groupDirectoryState();
      if (target.dataset.wsGroupAlias === page.detailGroupId) page.aliasDraft = { groupJid: page.detailGroupId, value: String(target.value).slice(0, 120) };
      return;
    }
    if (target.matches('[data-ws-business-query]')) { wsWorkspacePageState().filter = String(target.value || '').slice(0, 160); return; }
    if (target.matches('[data-ws-business-filter]')) { applyControlChange(target); return; }
    if (target.matches('[data-ws-workspace-search]')) { applyWorkspaceListFilter(target); return; }
    if (target.matches('#wsConversationSearch')) {
      state.conversationQuery = target.value;
      state.conversationWindowStart = 0;
      const list = $('.ws-session-list');
      if (list) list.innerHTML = renderConversationList();
      return;
    }
    if (target.matches('#wsConversationExternalId')) { state.createExternalId = target.value; return; }
    if (target.matches('#wsConversationTitle')) { state.createTitle = target.value; return; }
    if (target.matches('#wsAccountDisplayName')) { state.accountFormName = target.value; state.accountFormError = ''; return; }
    if (target.matches('#wsBroadcastText')) { state.broadcast.originalText = target.value; state.broadcast.caption = target.value; state.broadcast.translatedText = ''; state.broadcast.error = ''; return; }
    if (target.matches('#wsGroupMonitorJid')) { state.groupMonitor.draftJid = target.value; state.groupMonitor.error = ''; return; }
    if (target.matches('#wsGroupMonitorName')) { state.groupMonitor.draftName = target.value; return; }
    if (target.matches('[data-hot-profile-field]')) { state.hotProfileEdits[target.dataset.hotProfileField] = target.value; return; }
    const draft = currentDraft();
    const fields = {
      wsVisibleChat: 'captureText',
      wsCustomerName: 'customerName',
      wsCustomerPhone: 'customerPhone',
      wsCustomerCountry: 'customerCountry',
      wsCustomerLanguage: 'customerLanguage',
      wsCustomerProduct: 'customerProduct',
      wsCustomerBudget: 'customerBudget',
      wsCustomerStage: 'customerStage',
      wsCustomerIntent: 'customerIntent',
      wsCustomerTags: 'customerTags',
      wsCustomerNote: 'customerNote',
      wsFollowupNote: 'followupNote',
      wsNextFollow: 'nextFollow',
      wsReplyInput: 'replyInput',
    };
    const key = fields[target.id];
    if (!key) return;
    draft[key] = target.value;
    if (target.id === 'wsReplyInput' && draft.replyPreviewSource !== target.value) {
      draft.replyPreview = '';
      draft.replyPreviewSource = '';
      draft.replyError = '';
    }
    if (target.id === 'wsVisibleChat') {
      const rows = core.parseVisibleChat(target.value, state.captureDirection, draft.captureSenderDirections);
      const receive = rows.filter(row => row.direction === 'receive').length;
      const preview = $('#wsCapturePreview');
      if (preview) preview.textContent = capturePreviewText(rows, draft);
      const senders = $('#wsCaptureSenders');
      if (senders) senders.innerHTML = renderCaptureSenders(rows, draft);
      const button = $('[data-ws-action="import-visible"]');
      if (button) button.disabled = !activeConversation() || !rows.length || rows.some(row => !row.direction) || state.busy.import;
    }
  }
  async function restoreOrdinaryChat() {
    const account = activeAccount();
    if (monitorWorkspace || state.s5QaOffline || !ownsWorkspace() || state.wsWorkspaceView !== 'chat' || !account) return;
    const tabs = foregroundAccounts();
    if (!tabs.some(tab => tab.id === account.id)) {
      if (tabs.length) await switchAccount(tabs[0].id);
      return;
    }
    const context = captureContext('');
    if (state.busy.collector || collectionCapability(context.accountId).collectorState === 'login-visible' || ordinaryPresentationAccount === context.accountId) return;
    const generation = state.accountPresentationGeneration;
    const attempt = state.connectionAttemptGeneration;
    if (ordinaryPresentationRequest?.accountId === context.accountId
        && ordinaryPresentationRequest.generation === generation
        && ordinaryPresentationRequest.attempt === attempt) return ordinaryPresentationRequest.promise;
    const request = { accountId: context.accountId, generation, attempt };
    ordinaryPresentationRequest = request;
    const ownsRequest = () => !state.s5QaOffline && ordinaryPresentationRequest === request && ownsWorkspace()
      && state.wsWorkspaceView === 'chat' && state.activeAccountId === request.accountId
      && state.accountPresentationGeneration === request.generation
      && state.connectionAttemptGeneration === request.attempt;
    request.promise = wsBridge('open', context, null, { present: true }).then(result => {
      if (!ownsRequest()) return;
      if (result?.ok === false || result?.error) throw new Error(result.error || 'WS 账号页面打开失败。');
      ordinaryPresentationAccount = context.accountId;
      updateAccountStatus(result);
    }).catch(error => {
      if (state.s5QaOffline) return;
      if (ownsRequest()) {
        state.error = error.message || 'WS 账号页面打开失败。';
        setStatus('连接失败', wsErrorDetail(error));
        render();
      }
      throw error;
    }).finally(() => {
      if (ordinaryPresentationRequest === request) ordinaryPresentationRequest = null;
    });
    return request.promise;
  }
  function activate() {
    const host = getHost();
    if (!host || ownsWorkspace()) return;
    const firstBackgroundStart = startBackgroundRuntime();
    state.active = true;
    host.state.view = workspaceRoute;
    document.documentElement.dataset.view = workspaceRoute;
    state.error = '';
    const crumb = $('#crumbCurrent');
    if (crumb) crumb.textContent = workspaceTitle;
    $$('.nav-item').forEach(item => {
      const selected = item.dataset.view === workspaceRoute;
      item.classList.toggle('active', selected);
      if (selected) item.setAttribute('aria-current','page'); else item.removeAttribute('aria-current');
    });
    document.body.classList.add('ws-mode');
    render();
    if (groupExclusionsVisible()) void groupExclusionAction('refresh');
    const startGeneration = backgroundGeneration;
    if (backgroundStartPromise && backgroundStartGeneration === startGeneration) {
      if (!state.accountsLoading) {
        if (monitorWorkspace) void refreshGroupDiscoveryReadiness();
        else void restoreOrdinaryChat().catch(() => {});
      }
      return;
    }
    backgroundStartGeneration = startGeneration;
    let startAccount = null;
    const ownsStart = () => state.backgroundActive && startGeneration === backgroundGeneration
      && (!startAccount || (startAccount.id === state.activeAccountId && startAccount.generation === state.accountPresentationGeneration && startAccount.attempt === state.connectionAttemptGeneration));
    backgroundStartPromise = (async () => {
      const previousAccountId = state.activeAccountId;
      if (firstBackgroundStart || accountListStale) {
        accountListStale = false;
        await loadAccounts();
      }
      if (!ownsStart()) return;
      startAccount = { id: state.activeAccountId, generation: state.accountPresentationGeneration, attempt: state.connectionAttemptGeneration };
      if (monitorWorkspace) {
        if (activeAccount()) await loadGroupMonitor({ background: !firstBackgroundStart, silent: true });
        if (ownsStart() && ownsWorkspace()) {
          const view = state.wsWorkspaceView;
          if (view === 'group-monitor') {
            if (firstBackgroundStart) queueAutomaticGroupDiscovery();
            else void refreshGroupDiscoveryReadiness();
          }
          if (state.activeAccountId && ['groups', 'members', 'logs'].includes(view)) void refreshWorkspacePage();
        }
      } else if (activeAccount()) {
        const conversations = firstBackgroundStart || previousAccountId !== state.activeAccountId ? loadConversations() : null;
        if (ownsWorkspace()) await restoreOrdinaryChat().catch(() => {});
        await conversations;
        if (!ownsStart()) return;
        void refreshCollectionSummary({ background: true });
      }
      if (ownsStart()) {
        if (monitorWorkspace && collectionCapability().automaticGroupIdentityVerification) queueAutomaticGroupDiscovery();
        render();
      }
    })().catch(error => {
      if (ownsStart()) { state.error = error.message || 'WS 初始化失败。'; setStatus('连接失败', state.error); render(); }
    }).finally(() => {
      if (backgroundStartGeneration === startGeneration) {
        backgroundStartPromise = null;
        backgroundStartGeneration = 0;
      }
    });
  }
  function deactivate({ handoff = false } = {}) {
    if (!state.active) return;
    // Re-read the selected account's saved task on return, discarding earlier replies.
    resultSections.tasks.generation++;
    clearTimeout(allResults.timer);
    allResults.timer = null;
    void pauseVisibleIncrementalCapture();
    newNumberLogin = null;
    leaveCustomerOperation();
    cancelFollowupPreparation();
    if (groupAliasPress) cancelGroupAliasPress();
    captureWorkspaceNavScroll();
    const page = $('[data-ws-workspace-page]');
    if (page) wsWorkspacePageState(state.wsWorkspaceView).scrollTop = Number(page.scrollTop || 0);
    const hadPresentation = monitorWorkspace ? state.groupMonitorLoginVisible : state.wsWorkspaceView === 'chat';
    if (monitorWorkspace) { dedicatedLoginIntent = null; clearTimeout(automaticVerificationTimer); leaveGroupDiscoveryPage(true); }
    pendingVisibleSelection = null;
    state.active = false;
    state.groupMonitorLoginVisible = false;
    ordinaryPresentationAccount = '';
    ordinaryPresentationRequest = null;
    groupReading?.reset();
    assistDrawerResize = null;
    assistDrawerMove = null;
    unbindAssistPointerListeners();
    browserResizeObserver?.disconnect?.();
    browserResizeObserver = undefined;
    browserResizeObservedHost = undefined;
    lastResizeBounds = '';
    lastResizeGeometry = null;
    document.body.classList.remove('ws-mode');
    if (!handoff && hadPresentation && state.activeAccountId) void wsBridge('hide').catch(() => {});
  }
  function openWorkspace(route = workspaceRoute) {
    const target = controllers.get(route);
    if (!target) return;
    for (const peer of controllers.values()) if (peer !== target) peer.deactivate({ handoff: true });
    target.activate();
  }
  function closeWorkspaces() {
    for (const controller of controllers.values()) controller.deactivate();
  }
  async function exportWsData(accountId = '') { return api('/api/ws/export'+(accountId?'?accountId='+encodeURIComponent(accountId):''), { timeout: 30000 }); }
  async function listWsBackupAccounts() { return api('/api/ws/accounts', { timeout: 30000 }); }
  async function ensureWsBackupAccount(accountId, displayName, purpose) {
    const id = text(accountId);
    if (!id) throw new Error('备份中的 WS 账号编号为空。');
    const find = accounts => accounts?.find?.(item => text(item?.id).toLowerCase() === id.toLowerCase());
    const listed = await listWsBackupAccounts();
    if (!Array.isArray(listed.accounts)) throw new Error('无法读取 WS 账号清单，恢复已取消。');
    const existing = find(listed.accounts);
    if (existing) return { created: false, purpose: accountPurpose(existing) };
    const requestedPurpose = accountPurpose({ purpose });
    try {
      const result = await api('/api/ws/accounts', {
        method: 'POST', timeout: 30000, body: JSON.stringify({ id, displayName: text(displayName) || id, purpose: requestedPurpose }),
      }, { accountId: id });
      return { created: true, purpose: accountPurpose(result.account || { purpose: requestedPurpose }) };
    } catch (error) {
      const refreshed = find((await listWsBackupAccounts()).accounts);
      if (refreshed) return { created: false, purpose: accountPurpose(refreshed) };
      throw error;
    }
  }
  async function deleteWsBackupAccount(accountId) {
    const id=String(accountId||'').trim();if(!id||id==='default')throw new Error('不能删除默认 WS 账号。');
    return api('/api/ws/accounts/'+encodeURIComponent(id),{method:'DELETE',timeout:30000},{accountId:id});
  }
  async function importWsData(value, accountId = '') {
    if (!value || typeof value !== 'object') return { skipped: true };
    return api('/api/ws/import', { method: 'POST', timeout: 60000, body: JSON.stringify({...value,accountId:accountId||value.accountId||''}) });
  }
  if (!monitorWorkspace) window.__zhikeWsBackup = Object.freeze({ exportData: exportWsData, importData: importWsData, listAccounts: listWsBackupAccounts, ensureAccount: ensureWsBackupAccount, deleteAccount: deleteWsBackupAccount });
  if (!monitorWorkspace) window.__zhikeWsFollowups = Object.freeze({
    // Native WebView2 ingestion publishes ws.message/sync.updated as soon as
    // a batch is committed to the local SQLite sidecar.  Keep the renderer
    // refresh entry point explicit so newly collected messages trigger the
    // same list-sync → AI analysis → CRM/follow-up refresh path immediately,
    // instead of waiting for the 12-second safety poll.
    refresh: accountId => Promise.all([...controllers.values()].map(controller => controller.refresh(accountId))),
    load: async (limit = 8) => {
      const safeLimit = Math.min(30, Math.max(1, Number(limit) || 8));
      const result = await api(`/api/ws/followup-alerts?allAccounts=1&limit=${safeLimit}`);
      return Array.isArray(result.alerts) ? result.alerts : [];
    },
    openWorkspace: () => openWorkspace(),
  });
  function boot() {
    if (bootInitialized) return;
    const host = getHost();
    if (!host) {
      // The registry host is mounted asynchronously by the shell. Keep one
      // bounded retry timer instead of creating an unbounded timer chain on
      // every failed probe, and release it once the page is unloaded.
      if (bootRetryTimer == null) bootRetryTimer = setTimeout(() => {
        bootRetryTimer = null;
        boot();
      }, 50);
      return;
    }
    bootInitialized = true;
    const nav = $('#mainNav');
    if (!monitorWorkspace) nav?.addEventListener('click', event => {
      const item = event.target.closest('[data-view]');
      if (!item) return;
      if (controllers.has(item.dataset.view)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openWorkspace(item.dataset.view);
      } else closeWorkspaces();
    }, true);
    const view = $('#viewContainer');
    view?.addEventListener('click', event => {
      if (!ownsWorkspace()) return;
      const target = event.target;
      const workspaceItem = target?.closest?.('[data-ws-workspace-view]');
      if (workspaceItem) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const nextView = String(workspaceItem.dataset.wsWorkspaceView || '');
        if (!WS_WORKSPACE_VIEW_IDS.has(nextView)) return;
        const previousView = state.wsWorkspaceView;
        if (previousView !== nextView) newNumberLogin = null;
        const checkGroupDiscovery = groupDiscoveryViewNeedsReadiness(previousView, nextView);
        wsWorkspacePageState(state.wsWorkspaceView).scrollTop = Number(document.querySelector('[data-ws-workspace-page]')?.scrollTop || 0);
        // The next chat visit cannot reuse an unfinished presentation from
        // the previous subpage. An already presented session stays reusable.
        if (state.wsWorkspaceView === 'chat' && nextView !== 'chat') {
          pendingVisibleSelection = null;
          ordinaryPresentationRequest = null;
          leaveCustomerOperation();
          cancelFollowupPreparation();
        }
        if (state.groupMonitorLoginVisible && nextView !== 'group-monitor') {
          dedicatedLoginIntent = null;
          state.groupMonitorLoginVisible = false;
          void wsBridge('hide', captureContext('')).catch(() => {});
        }
        if (nextView !== 'chat') void pauseVisibleIncrementalCapture();
        state.wsWorkspaceView = nextView;
        wsWorkspacePageState(nextView);
        const showPending = workspaceItem.hasAttribute('data-ws-group-directory-pending');
        const showVerified = workspaceItem.hasAttribute('data-ws-group-directory-verified');
        if (monitorWorkspace && nextView === 'groups' && (showPending || showVerified)) {
          const page = groupDirectoryState();
          page.groupFilters = { identity: showVerified ? 'verified' : 'unverified', monitoring: 'all', memberCount: 'all', permission: 'all', collection: 'all' };
          page.filter = '';
          page.showSelectedOnly = false;
          page.detailGroupId = '';
          page.aliasDraft = null;
          page.page = 1;
          page.scrollTop = 0;
        }
        writeWsWorkspaceState(nextView, state.wsWorkspaceNavCollapsed);
        render();
        if (checkGroupDiscovery) void refreshGroupDiscoveryReadiness();
        if (monitorWorkspace && collectionCapability().automaticGroupIdentityVerification) queueAutomaticGroupDiscovery();
        if (nextView === 'chat') {
          void refreshFrontAccountUnread();
          void restoreOrdinaryChat().catch(() => {});
        }
        else if (nextView === 'contacts' || nextView === 'group-reading' || nextView === 'group-monitor' || nextView === 'members' || wsWorkspacePageState(nextView).status === '尚未刷新') void refreshWorkspacePage();
        return;
      }
      // Page-layer drawer clicks close the drawer when they land outside it.
      // The native WS host is explicitly excluded so normal chatting remains
      // uninterrupted while the auxiliary panel is open.
      if (state.wsWorkspaceView === 'chat' && state.assistDrawerOpen && !target?.closest?.('#wsAssistDrawer, #wsBrowserHost, .ws-assist-launcher, button, input, select, label, [data-ws-action="toggle-right"], [data-ws-action="open-assist-drawer"]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeAssistDrawer();
        return;
      }
      const element = target?.closest?.('[data-ws-action]');
      if (!element) return;
      if (element.dataset.wsAction === 's5-update' && (!event.isTrusted || !element.closest('[data-ws-s5-update]'))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      Promise.resolve(handleAction(element.dataset.wsAction, element)).catch(error => {
        state.error = error.message || 'WS 操作失败，请重试。';
        toast(state.error, 'x');
        render();
      });
    }, true);
    view?.addEventListener('pointerdown', event => {
      if (!ownsWorkspace()) return;
      holdGroupAliasButton(event);
      const target = event.target;
      if (target?.closest?.('[data-ws-action="assist-drawer-handle"]')) {
        handleAssistDrawerResizeStart(event);
        return;
      }
      if (target?.closest?.('[data-assist-drawer-drag]')) handleAssistDrawerMoveStart(event);
    }, true);
    view?.addEventListener('change', event => {
      if (!ownsWorkspace()) return;
      if (!event.target.closest('.ws-workbench-page')) return;
      event.stopImmediatePropagation();
      if(state.wsWorkspaceView==='group-reading' && event.target.matches('[data-reading-group],[data-reading-day],[data-designated-message]')){
        const page=wsWorkspacePageState('group-reading');
        let key=page.designatedReads?.messageId||'';
        if(event.target.matches('[data-reading-group]')){page.readingGroup=event.target.value;key='';}
        else if(event.target.matches('[data-reading-day]'))page.readingDay=event.target.value||readingToday();
        else key=event.target.value;
        page.designatedReads=null;page.error='';page.readingRequest={};render({skipNativeResize:true});
        if(page.readingGroup)void readDesignated(page,'readingList',key);
        return;
      }
      if (event.target.matches('[data-result-account]')) {
        selectResultAccount(event.target.dataset.resultAccount,event.target.value);
        return;
      }
      if (event.target.matches('[data-ws-foreground-picker]')) {
        const id = event.target.value;
        if (monitorWorkspace || state.wsWorkspaceView !== 'chat' || !state.accounts.some(account => account.id === id && accountPurpose(account) === 'ordinary')) return;
        rememberForegroundAccount(id);
        render();
        if (id === state.activeAccountId) void restoreOrdinaryChat().catch(() => {});
        else void switchAccount(id);
        return;
      }
      if (event.target.matches('[data-ws-group-channel]')) {
        const select=event.target, groupJid=select.dataset.wsGroupChannel, context=groupMonitorContext();
        const page=groupDirectoryState();
        if (page.detailGroupId!==groupJid || !isGroupMonitorAccount()) return;
        select.disabled=true;
        void api(`/api/ws/accounts/${encodeURIComponent(context.accountId)}/groups/${encodeURIComponent(groupJid)}/channel`,
          {method:'PATCH',body:JSON.stringify({channel:select.value})},context).then(()=>{
            if (contextCurrent(context)) { toast('群组建档渠道已保存'); void loadGroupMonitor({silent:true,catalogOnly:true}); }
          }).catch(error=>{if(contextCurrent(context)){toast(error.message);render({skipNativeResize:true});}});
        return;
      }
      applyControlChange(event.target);
    }, true);
    view?.addEventListener('input', event => {
      if (!ownsWorkspace()) return;
      if (!event.target.closest('.ws-workbench-page')) return;
      applyInput(event.target);
    }, true);
    view?.addEventListener('submit', event => {
      if (!ownsWorkspace()) return;
      const form = event.target?.closest?.('[data-ws-business-form]');
      if (!form) return;
      event.preventDefault(); event.stopImmediatePropagation();
      void handleAction('business-search', { dataset: { businessView: form.dataset.wsBusinessForm } });
    }, true);
    // keydown Escape closes the assistant drawer without touching the native chat surface.
    view?.addEventListener('keydown', event => {
      if (!ownsWorkspace()) return;
      const target = event.target;
      if (event.key === 'Escape' && state.assistDrawerOpen && target?.closest?.('#wsAssistDrawer')) {
        event.preventDefault();
        closeAssistDrawer();
        return;
      }
      if (target?.id === 'wsAccountDisplayName') {
        if (event.key === 'Escape') { event.preventDefault(); cancelAccountForm(); return; }
        if (event.key === 'Enter') { event.preventDefault(); void createAccount(); return; }
      }
      if (target?.id === 'wsVisibleChat' && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        importVisible();
      }
    }, true);
    // Windowed rendering keeps the DOM bounded even after browsing an account
    // with tens of thousands of conversations. Reaching the rail end advances
    // to the next fixed-size window instead of rebuilding every prior row.
    view?.addEventListener('scroll', event => {
      if (!ownsWorkspace()) return;
      const list = event.target;
      if (state.groupMonitorLoginVisible && list?.matches?.('[data-ws-workspace-page="group-monitor"]')) queueResizeWsView();
      if (!(list instanceof Element) || !list.classList.contains('ws-session-list')) return;
      if (list.scrollHeight - list.scrollTop - list.clientHeight > 240) return;
      const query = state.conversationQuery.trim().toLocaleLowerCase();
      const matchCount = query
        ? state.conversations.reduce((count, item) => count + (`${item.title || ''} ${item.externalId || ''} ${item.lastMessageText || ''}`.toLocaleLowerCase().includes(query) ? 1 : 0), 0)
        : state.conversations.length;
      if (state.conversationWindowStart + CONVERSATION_RENDER_BATCH >= matchCount || conversationLoadFrame) return;
      conversationLoadFrame = requestAnimationFrame(() => {
        conversationLoadFrame = 0;
        if (!state.active || !list.isConnected) return;
        state.conversationWindowStart += CONVERSATION_RENDER_BATCH;
        list.innerHTML = renderConversationList();
        list.scrollTop = 0;
      });
    }, true);
    // WS BrowserView is docked to the workbench viewport; page scrolling is
    // disabled in ws-mode, so it must not chase nested scroll containers.
    if (monitorWorkspace) window.zhikeDesktop?.on?.('sync.updated', refreshCommittedGroupCatalog);
    else window.zhikeDesktop?.on?.('sync.updated', payload => { void refreshCommittedVisibleCapture(payload); });
    window.zhikeDesktop?.onWsStatus?.(payload => {
      if (!payload || state.s5QaOffline || !state.backgroundActive) return;
      const payloadAccountId = text(payload.accountId);
      if (payloadAccountId && !state.accounts.some(account => String(account.id) === payloadAccountId)) return;
      if (monitorWorkspace && payload.eventName === 'group-discovery-progress') { onGroupDiscoveryProgress(payload); return; }
      if (payload.restoreAccountId) {
        if (!state.accounts.some(account => String(account.id) === String(payload.restoreAccountId))) return;
        void cancelAllAiWork();
        ++state.accountLoadSequence;
        state.pendingRestoreAccountId = String(payload.restoreAccountId);
        resetAccountPresentation(payload.restoreAccountId);
        writeStoredAccountId(state.activeAccountId);
        state.accountBusy = false;
        updateAccountStatus({ ...payload, accountId: state.activeAccountId, status: payload.status || '连接失败' });
        // The restore event can arrive before the first account-list response.
        // Always reload the list so the pending account is resolved instead of
        // leaving the sidebar empty until a manual refresh.
        void loadAccounts();
        render();
        return;
      }
      if (!payloadAccountId && !ownsWorkspace()) return;
      const wasConnected = state.wsStatus === '已连接';
      updateAccountStatus(payload);
      if (payloadAccountId && payload.status) {
        // Keep the non-active account rail current without rebuilding the
        // live WS shell. updateAccountStatus also handles direct bridge
        // responses; this explicit branch documents the background event
        // boundary and protects the multi-account path from future refactors.
        updateAccountStatusDom(payloadAccountId, payload.status);
      }
      if (payloadAccountId && payloadAccountId !== String(state.activeAccountId || 'default')) {
        if (state.backgroundActive && (payload.status === '已连接' || payload.eventName || payload.accepted != null || payload.queuedForRetry)) void requestAccountPipelineRefresh(payloadAccountId);
        return;
      }
      if (monitorWorkspace) {
        if (payload.eventName === 'group-directory-layout-changed') return;
        if (state.backgroundActive && collectionReady('groupMonitoring') && (payload.eventName || payload.accepted != null)) void loadGroupMonitor({ background: true, silent: true });
        return;
      }
      if (payload.eventName === 'collection-complete' || payload.coverage === 'read-history-complete') state.readHistoryAutoStarted = false;
      // Native background heartbeats arrive every few seconds without a new
      // detail string. Replacing the status text with the default sentence on
      // each tick makes the compact toolbar re-measure and can move the
      // embedded WebView/scrollbar even though no business state changed.
      const isTelemetryTick = payload.eventName === 'background-tick' && !text(payload.detail);
      if (isTelemetryTick && payload.status === state.wsStatus) updateStatusDom();
      else if (!payloadAccountId && payload.status) setStatus(payload.status, payload.detail || '');
      if (state.backgroundActive && collectionReady()) {
        if (payload.accepted != null || payload.queuedForRetry) state.wsDetail = payload.detail || state.wsDetail;
        // QR login completes asynchronously after the Open/Reload action.
        // The first connected status event is therefore the other discovery
        // boundary: refresh the account once here so the group picker is
        // populated without requiring a second manual click.  Subsequent
        // heartbeat ticks keep the cheap summary refresh only.
        if (!wasConnected && payloadAccountId === String(state.activeAccountId || 'default')) void loadConversations();
        void refreshCollectionSummary({ background: payload.background === true || payload.eventName === 'background-tick' || payload.accepted != null || payload.queuedForRetry });
      }
    });
    window.addEventListener('resize', () => {
      if (ownsWorkspace()) {
        const normalizedOffset = normalizeAssistDrawerOffset(state.assistDrawerOffset);
        if (normalizedOffset.y !== state.assistDrawerOffset.y) {
          state.assistDrawerOffset = normalizedOffset;
          writeAssistDrawerState('offset', normalizedOffset);
          const drawer = $('#wsAssistDrawer');
          drawer?.style?.setProperty('--ws-assist-drawer-offset-y', `${normalizedOffset.y}px`);
        }
        queueResizeWsView();
      }
    });
    window.addEventListener('beforeunload', () => {
      if (bootRetryTimer != null) { clearTimeout(bootRetryTimer); bootRetryTimer = null; }
      stopBackgroundRuntime();
    });
    window.addEventListener('offline', () => {
      if (state.s5QaOffline) return;
      ++networkProbeGeneration;
      state.networkStatus = 'offline';
      if (monitorWorkspace) resetGroupDiscovery({ retryOnReturn: true });
      render();
    });
    window.addEventListener('online', () => { void probeRecoveredNetwork(); });
    observer = new MutationObserver(() => {
      if (!rendering && ownsWorkspace() && !$('#viewContainer .ws-workbench-page')) render();
    });
    if (view) observer.observe(view, { childList: true });
    const routeObserver = new MutationObserver(() => {
      if (state.active && !ownsWorkspace()) deactivate({ handoff: controllers.has(host.state.view) });
    });
    routeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-view'] });
    window.addEventListener('beforeunload', () => routeObserver.disconnect(), { once: true });
  }
  controllers.set(workspaceRoute, {
    modulePurpose, activate, deactivate, refresh: requestAccountPipelineRefresh, acceptConvertedAccount, setQaOfflineMode,
  });
  if (!monitorWorkspace) mountWsWorkbench(GROUP_MONITOR_PURPOSE, controllers, s5Update);
  boot();
})();

