'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertDurableWsCaptureHandoff } = require('./ws-capture-handoff-contract.cjs');

const repo = path.resolve(__dirname, '..', '..');
const api = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Services', 'ApiClient.cs'), 'utf8');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const xaml = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml'), 'utf8');
const capability = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/WsCollectionCapability.cs'), 'utf8');
const script = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1] || '';

assert.match(api, /record WsGroupMembershipEventDto\(/, 'native API must model WS group membership events');
assert.match(api, /GroupEvents\s*=\s*null/, 'ingest batches must carry optional group events without breaking old message packets');
assert.match(api, /request\.GroupEvents[\s\S]*Count\s*==\s*0/, 'validation must allow a group-events-only ingest batch');
assert.match(host, /groupEvents/, 'native WS bridge must parse groupEvents from collector packets');
assert.match(host, /new WsGroupMembershipEventDto\(/, 'native bridge must normalize group event DTOs before queueing');
assert.match(host, /new WsIngestBatchRequestDto\([\s\S]*groupEvents/, 'group events must be sent with the normal durable WS ingest batch');
assert.match(host, /sharedState\s*=\s*receipt\.AcknowledgedEventIds\.Count > 0/, 'group facts confirmed by the sidecar refresh shared CRM state');
assert.match(host, /WsCollectorIngress\.TryAuthorize\([\s\S]*out fromBackgroundCollector/,
  'group-event authority must derive from host-owned source control, not the page role claim');
assert.match(host, /if \(groupMonitorOnly && fromBackgroundCollector[\s\S]*root\.TryGetProperty\("groupEvents"/,
  'group membership data requires the dedicated purpose and the current collector');
assert.match(host, /ws-native-group-monitor/, 'native bridge must reject untrusted group-event sources');
assert.match(host, /configure-group-monitor/, 'desktop bridge must expose group monitor configuration');
assert.match(host, /start-group-monitor/, 'desktop bridge must expose group monitor start');
assert.match(host, /pause-group-monitor/, 'desktop bridge must expose group monitor pause');
assert.match(host, /stop-group-monitor/, 'desktop bridge must expose group monitor stop');
assert.match(host, /__zhikeWsConfigureGroupMonitor/, 'group monitor configuration must target the collector page API');
assert.match(host, /__zhikeWsGroupMonitor(Start|Tick)/, 'group monitor must have a collector-only heartbeat/start API');
assert.match(host, /__zhikeWsGroupMonitorPause/, 'group monitor must expose a collector-only pause API');
assert.match(host, /__zhikeWsGroupMonitorStop/, 'group monitor must expose a collector-only stop API');
assert.match(script, /groupEvents/, 'collector packets must include the group event envelope');
assert.match(script, /destinationMatches\(\)/, 'selected-group identity is verified before observation');
assert.match(script, /participantPanel\(\)/, 'observer reads explicitly rendered group participants');
assert.match(script, /type, explicitId \|\| eventAt, eventAt/, 'system transitions carry timestamps');
assert.match(script, /申请加入|等待审核|join request|approval pending/, 'join requests are excluded');
assert.match(script, /groupMonitorHash/, 'observations have stable deduplication identifiers');
assertDurableWsCaptureHandoff(host);
assert.match(host, /Serialize\(receipt\.AcknowledgedEventIds\)[\s\S]{0,180}__zhikeWsAcknowledgeGroupEvents/, 'acknowledge exactly the persisted event IDs to the current collector');
assert.match(script, /target-not-visible|group-not-verified/, 'unobserved targets report coverage gaps');
const begin = host.indexOf('private async Task<BridgeResponse> ConfigureGroupMonitorAsync(');
const end = host.indexOf('private async Task<List<StoredWsAccount>> LoadWsAccountsAsync(', begin);
assert.ok(begin > 0 && end > begin, 'independent group configuration boundaries must exist');
const groupMonitorMethod = host.slice(begin, end);
assert.match(groupMonitorMethod, /ConfigureGroupMonitorAsync[\s\S]*ExecuteCollectorCommandAsync/,
  'configuration executes through the running independent collector gateway');
assert.match(groupMonitorMethod, /"pause" => "Pause"[\s\S]*"Stop"/,
  'safe monitor stop and pause remain available');
assert.doesNotMatch(groupMonitorMethod, /session\.View\.CoreWebView2\.ExecuteScriptAsync/,
  'group monitor never falls back to foreground chat');
assert.match(capability, /GroupMonitoring => Purpose == "group-monitor"/);
assert.match(host, /case "configure-group-monitor":[\s\S]*ConfigureGroupMonitorAsync/);
assert.match(host, /case "start-group-monitor":[\s\S]*SetGroupMonitorStateAsync/);

const command = host.slice(host.indexOf('private async Task<BridgeResponse> ExecuteCollectorCommandAsync'), host.indexOf('private void SyncPooledWsPresentation'));
assert.match(command, /IsAllowedWsPopupNavigation\(source\)[\s\S]*ExecuteCollectorScriptAsync\(session, script, cancellationToken\)[\s\S]*epoch != _wsCollectorEpoch\.GetValueOrDefault\(collector\) \|\| source != collector\.CoreWebView2\?\.Source/,
  'discovery commands execute only on the trusted current collector document');
assert.match(command, /if \(explicitGroupDiscovery\)[\s\S]*IsGroupDiscoveryReady\(session, collector, discoveryProducer\)[\s\S]*discoveryProducer\.GroupDiscoveryScanId = string\.Empty[\s\S]*ExecuteCollectorScriptAsync[\s\S]*!CaptureProducerCurrent\(session, collector, discoveryProducer\)[\s\S]*ProjectGroupDiscovery\(discovery, allowRowStructure, allowRowStructure && verifyGroupIdentities\)[\s\S]*discoveryProducer\.GroupDiscoveryScanId = StringValue\(groupDiscovery, "scanId"\)/,
  'the explicit result replaces raw diagnostic fields with the same projection as progress');
assert.match(command, /var allowRowStructure = groupFilter is not null && OwnsGroupFilterScope\(session, collector, discoveryProducer, groupFilter\);[\s\S]*ProjectGroupDiscoveryRows\(result, coverage, allowBoundOpenedEvidence: allowRowStructure && verifyGroupIdentities\)[\s\S]*result = JsonSerializer\.SerializeToElement\(new\s*\{[\s\S]*groupDiscovery, groupConversations,\s*unverifiedGroupNames = verifyGroupIdentities \? \[\] : ProjectUnverifiedGroupNames\(result\),\s*unverifiedGroupNamesTruncated = !verifyGroupIdentities && GetBool\(result, "unverifiedGroupNamesTruncated"\)/,
  'only an explicit scoped discovery returns sanitized names');
assert.match(host, /groupMonitor && producer is not null[\s\S]*?_wsAccountPurposes\.GetValueOrDefault\(session\.AccountId\) == session\.Purpose[\s\S]*?CaptureProducerCurrent\(session, collector, producer\)[\s\S]*?PublishGroupDiscoveryProgress\(session, producer, discovery, tick\)/);
assert.match(host, /OwnsGroupFilterScope\(session, collector, producer, filter\);\s*if \(ProjectGroupDiscovery\(discovery, allowRowStructure, allowRowStructure && filter\?\.VerifyGroupIdentities == true\) is not \{ \} groupDiscovery[\s\S]*StringValue\(groupDiscovery, "scanId"\) != producer\.GroupDiscoveryScanId[\s\S]*?eventName = "group-discovery-progress"/,
  'only the current requested scan publishes scoped discovery progress');
assert.match(host, /verifiedOnly = filter\?\.VerifyGroupIdentities == true \|\| StringValue\(groupDiscovery, "coverage"\) is "verified-visible-sidebar" or "opened-group-only"[\s\S]*unverifiedGroupNames = verifiedOnly \? \[\] : ProjectUnverifiedGroupNames\(tick\),[\s\S]*unverifiedGroupNamesTruncated = !verifiedOnly && GetBool\(tick, "unverifiedGroupNamesTruncated"\),[\s\S]*JsonElement\.DeepEquals\(producer\.GroupDiscoveryProgress, progress\)[\s\S]*PublishWsStatus\(progress\)/,
  'correlated progress omits pending names for verified-only results');
assert.match(command, /if \(StringValue\(result, "coverage"\) == "verified-visible-sidebar"\)[\s\S]*?groupFilter is null \|\| discoveryProducer is null \|\| !OwnsGroupFilterScope\(session, collector, discoveryProducer, groupFilter\)[\s\S]*?ProjectVisibleSidebarDiscovery\(result\)[\s\S]*?discoveryProducer\.GroupDiscoveryScanId = StringValue\(sidebar\.GetProperty\("groupDiscovery"\), "scanId"\);\s*retainGroupFilter = true;/,
  'only the owned explicit filter operation can return passive sidebar rows and keep their packet token');
const sidebar = host.slice(host.indexOf('private static JsonElement? ProjectVisibleSidebarDiscovery'), host.indexOf('private static JsonElement? ProjectOpenedGroupDiscovery'));
assert.match(sidebar, /filterDiagnostic is not \("filter-bar-unverified" or "group-control-unavailable"\)/);
assert.match(sidebar, /rows\.GetArrayLength\(\) != GetInt\(groupDiscovery, "verifiedGroupCount"\)/);
assert.match(sidebar, /ProjectGroupDiscoveryRows\(result, coverage\);\s*if \(groupConversations\.Length != rows\.GetArrayLength\(\)\) return null;/);
const rows = host.slice(host.indexOf('private static JsonElement[] ProjectGroupDiscoveryRows'), host.indexOf('private static JsonElement? ProjectVisibleSidebarDiscovery'));
assert.match(rows, /Regex\.IsMatch\(groupJid,[^\n]+\|\| !ids\.Add\(groupJid\)/);
assert.match(rows, /var isBoundOpenedEvidence = requestedEvidence is OpenedMessageQuorumEvidence or OpenedTitledMessageQuorumEvidence or OpenedOwnedHeaderEvidence or OpenedTitledOwnedHeaderEvidence;/);
assert.match(rows, /if \(allowBoundOpenedEvidence && coverage == "page-list-limit" && !isBoundOpenedEvidence\) continue;/);
assert.match(rows, /if \(isBoundOpenedEvidence && \(!allowBoundOpenedEvidence \|\| coverage is not \("opened-group-only" or "page-list-limit"\)[\s\S]*IsBoundOpenedGroupRow\(row, "groupJid", manual: coverage == "page-list-limit"\)[\s\S]*?ProjectGroupIdentityEvidence\(id, requestedEvidence\);\s*if \(identityEvidence\.Length == 0 && HasGroupAdapterFields\(row\)\) continue;/);
assert.doesNotMatch(sidebar, /unverifiedGroupNames|filterToolbarDetail|messages|previewText/);
assert.match(host, /if \(StringValue\(root, "coverage"\) == "verified-visible-sidebar" && \(!groupMonitorOnly \|\| filterToken\.Length == 0\)\) return;/,
  'passive sidebar packets require a dedicated scoped filter token');
assert.match(command, /groupFilter is not null && discoveryProducer is not null && StringValue\(result, "coverage"\) == "opened-group-only"[\s\S]*?!OwnsGroupFilterScope\(session, collector, discoveryProducer, groupFilter\)[\s\S]*?ProjectOpenedGroupDiscovery\(result\)[\s\S]*?discoveryProducer\.GroupDiscoveryScanId = StringValue\(openedGroup\.GetProperty\("groupDiscovery"\), "scanId"\);\s*retainGroupFilter = true;/,
  'a verified open group fallback retains the same live dedicated scope and exact scan');
assert.match(host, /if \(!OwnsFilteredPacket\(\)\) return;[\s\S]*?filterToken\.Length != 0 && StringValue\(root, "coverage"\) == "opened-group-only"[\s\S]*?openedRows\.GetArrayLength\(\) != 1[\s\S]*?!IsOpenedGroupJidOnlyRow\(openedRows\[0\], "conversationKey"\)[\s\S]*?openedMessages\.GetArrayLength\(\) != 0[\s\S]*?root\.TryGetProperty\("groupEvents", out _\)\)\) return;/,
  'the filter-scoped opened group packet can carry only one independently proven group JID');
const names = host.slice(host.indexOf('private static string[] ProjectUnverifiedGroupNames'), host.indexOf('private static JsonElement? ProjectGroupDiscovery'));
assert.match(names, /EnumerateArray\(\)\.Take\(30\)/);
assert.match(names, /if \(name\.Length > 100\) name = name\[\.\.\(char\.IsHighSurrogate\(name\[99\]\) \? 99 : 100\)\]/);
assert.match(names, /UnicodeCategory\.Control[\s\S]*UnicodeCategory\.Format[\s\S]*UnicodeCategory\.ParagraphSeparator/);
const diagnostic = host.slice(host.indexOf('private static JsonElement? ProjectGroupDiscovery'), host.indexOf('private static bool IsGroupDiscoveryScanId'));
assert.doesNotMatch(diagnostic, /unverifiedGroupNames/, 'closed diagnostic payload retains only counts and reason codes');
assert.match(diagnostic, /value\.ValueKind == JsonValueKind\.Number\s*&& value\.TryGetInt32\(out var count\) \? Math\.Clamp\(count, 0, 50_000\) : 0/);
assert.match(diagnostic, /observedRows = Count\("observedRows"\)/);
assert.match(diagnostic, /unidentifiedGroupRows = Math\.Min\(Count\("unidentifiedGroupRows"\), observedRows\)/);
assert.match(diagnostic, /listRoot is "none" or "pane-side" or "semantic"/);
assert.match(diagnostic, /zeroReason is \("list-unavailable" or "no-rendered-rows" or "group-id-unverified" or "no-group-evidence"\)/);
assert.match(diagnostic, /openedPane is "not-checked" or "no-visible-pane" or "missing-header" or "missing-binding" or "conflicting-binding" or "verified"/);
const handoff = host.slice(host.indexOf('private async Task<BridgeResponse> HandleCollectorActionAsync'), host.indexOf('private async Task<BridgeResponse> ExecuteCollectorCommandAsync'));
assert.match(handoff, /_wsCollectorLoginRequests\.Remove\(session\.Purpose\);[\s\S]*else if \(action == "resume-collector"\)[\s\S]*if \(groupMonitor\) SyncPooledWsPresentation\(\);[\s\S]*ProbeWsGroupCollectorReadinessAsync\(session, collector, cancellationToken\)[\s\S]*StartWsCollectorAsync\(session, cancellationToken\)/,
  'dedicated resume hands the existing view to the fixed hidden host before probing or installing');
const presentation = host.slice(host.indexOf('private void SyncPooledWsPresentation'), host.indexOf('private void AttachLegacyHandlers'));
assert.match(presentation, /session\.CollectorView is \{ \} collector[\s\S]*showCollector \? WsOverlayHost : WsCollectorHost[\s\S]*target\.Children\.Add\(collector\)/);
assert.doesNotMatch(presentation, /\.Navigate\(|\.Reload\(|\.Close\(|new WebView2/);
assert.match(xaml, /x:Name="WsCollectorHost" Width="1280" Height="900"/);
assert.match(host, /__zhikeWsDiscoverAll\?\.\(true\)[\s\S]*?__zhikeWsDiscoverAll\?\.\(\)[\s\S]*?cancellationToken, explicitGroupDiscovery/,
  'only explicit dedicated discovery may sample a manually selected group');
assert.match(host, /purpose != WsAccountPurpose\.GroupMonitor && action is \("configure-group-monitor" or "start-group-monitor" or "discover-group-filter" or "verify-group-identities"\)/,
  'the untrusted renderer cannot dispatch a filter mutation on the ordinary role');
assert.match(host, /case "discover-group-filter":[\s\S]*?ExecuteCollectorCommandAsync\([\s\S]*?explicitGroupDiscovery: true, groupFilterDiscovery: true/);
assert.match(host, /case "verify-group-identities":[\s\S]*?ExecuteCollectorCommandAsync\([\s\S]*?explicitGroupDiscovery: true, groupFilterDiscovery: true, verifyGroupIdentities: true/);
assert.match(host, /action == "verify-group-identities" && !IsValidGroupVerificationRequest\(payload, requestAccountId\)[\s\S]*?case "verify-group-identities":[\s\S]*?automaticGeneration: GetBool\(payload, "automatic"\) \? payload\.GetProperty\("groupDiscoveryGeneration"\)\.GetString\(\) : null/,
  'automatic verification must carry the exact generation supplied in the validated dedicated request');
assert.match(command, /if \(automaticGeneration is not null && !OwnsAutomaticGroupGeneration\(session, collector, discoveryProducer, automaticGeneration\)\)[\s\S]*?groupFilter = new\([^;]*requestRoute, requestShell, verifyGroupIdentities, automaticGeneration\);/,
  'native verifies the lease before assigning the token used for polling and durable ingress');
assert.match(host, /_pendingGroupCollectorOpen = openScope;[\s\S]*?AutomaticGeneration: not null[\s\S]*?CancelCollectorGroupFilterAsync\(current, producer, filter\)[\s\S]*?await _wsAccountMutationGate\.WaitAsync/,
  'a foreground collector open supersedes an automatic verification before waiting on the busy collector');
assert.match(host, /if \(action == "verify-group-identities" && !S5QaRuntime\.LiveWhatsAppAllowed\)[\s\S]*?GROUP_IDENTITY_VERIFICATION_UNAVAILABLE[\s\S]*?#else\s*if \(action == "verify-group-identities"\)[\s\S]*?GROUP_IDENTITY_VERIFICATION_UNAVAILABLE/);
assert.match(host, /private bool OwnsGroupFilterScope[\s\S]*?filter\.RouteGeneration == Volatile\.Read\(ref _routeGeneration\)[\s\S]*?filter\.ShellGeneration == Volatile\.Read\(ref _shellDocumentGeneration\)[\s\S]*?\(_wsGroupMonitorPageActive \|\| _wsGroupDirectoryPageActive\) && _currentRoute == "ws-group-workbench"[\s\S]*?_wsPresentationAccountId, session\.AccountId[\s\S]*?!ReferenceEquals\(collector, _wsView\)[\s\S]*?CaptureProducerCurrent\(session, collector, producer\)/,
  'filter actions require the current account, shell, route and hidden authorized collector');
const capabilityScope = host.slice(host.indexOf('private JsonElement CollectionCapabilityFor'), host.indexOf('private void PublishCollectorState'));
assert.match(capabilityScope, /IsGroupDiscoveryReady\(session, collector, producer\)[\s\S]*session\.Generation\}:\{producer\.Epoch\}[\s\S]*fields\["groupDiscoveryReady"\][\s\S]*fields\["groupDiscoveryGeneration"\]/);
assert.match(capabilityScope, /fields\["adaptiveGroup"\][\s\S]*?accessibility = "dom-semantics-only", officialApi = "unsupported"[\s\S]*?ocr = "unsupported", ocrReason = "unpackaged-windows"[\s\S]*?members = "visible-authorized-only", fullMembership = "unsupported", receipts = "unsupported"/);
const start = host.slice(host.indexOf('private async Task StartWsCollectorAsync'), host.indexOf('private async Task RetireWsCaptureProducerAsync'));
assert.match(start, /typeof window\.__zhikeWsDiscoverGroupFilter==='function'[\s\S]*if \(!CaptureProducerCurrent\(session, view, producer\)\) return;\s*_wsCollectorStarted\.Add\(view\);\s*if \(IsGroupDiscoveryReady\(session, view, producer\)\) PublishCollectorState/,
  'readiness notification follows installation of the dedicated adapter under current authority');
const filterWait = host.slice(host.indexOf('private Task<WsGroupFilterPollResult> ExecuteCollectorGroupFilterAsync'), host.indexOf('private async Task StopWsCollectorAsync'));
assert.match(filterWait, /filter\.VerifyGroupIdentities \? "true" : "false"[\s\S]*?__zhikeWsCaptureSession !== \{\{sessionId\}\}[\s\S]*?bridgeState:'capture-replaced'[\s\S]*?typeof window\.__zhikeWsDiscoverGroupFilter !== 'function'[\s\S]*?bridgeState:'entry-missing'[\s\S]*?__zhikeWsDiscoverGroupFilter\(\{\{token\}\}, \{\{verify\}\}\)[\s\S]*?WsGroupFilterPolling\.RunAsync\(deadline => ExecuteCollectorScriptAsync\(session, script, deadline\),\s*\(\) => OwnsGroupFilterScope\(session, collector, producer, filter\), WsGroupFilterPolling\.Budget\(filter\.VerifyGroupIdentities\), cancellationToken\)/,
  'each group filter poll uses the exact current capture session, token and scoped native deadline');
assert.match(command, /contextChanged \|\| !OwnsGroupFilterScope\(session, collector, discoveryProducer, groupFilter\)\s*\? WsGroupFilterPolling\.ScopeChanged\(groupPoll\.ElapsedMs\) : groupPoll\.Failure;[\s\S]*?\["filterFailure"\] = new \{ source = filterFailure\.Source, stage = filterFailure\.Stage, code = filterFailure\.Code, elapsedMs = filterFailure\.ElapsedMs, observation = filterFailure\.Observation \}[\s\S]*?filterFailure is \{ Source: "adapter", Reason: "group-filter-unavailable" \}\s*\? StringValue\(result, "filterDiagnostic"\) : string\.Empty;/,
  'native scope and the typed source are authoritative and only an adapter denial can carry layout diagnostics');
assert.match(command, /if \(filterDiagnostic is "list-unavailable" or "sidebar-unavailable" or "filter-bar-unverified" or "group-control-unavailable"\)\s*failure\["filterDiagnostic"\] = filterDiagnostic;/);
assert.match(command, /if \(filterDiagnostic == "filter-bar-unverified"\)\s*\{\s*var detail = StringValue\(result, "filterToolbarDetail"\);\s*if \(detail is "toolbar-not-found" or "control-family-unverified" or "active-unobserved" or "active-conflicting" or "controls-conflicting"\)\s*failure\["filterToolbarDetail"\] = detail;/,
  'only an owned, unverified toolbar may expose a known structural reason to the UI');
assert.match(host, /filter\.Token == filterToken[\s\S]*?OwnsGroupFilterScope\(sourceSession, sourceView, producer, filter\)[\s\S]*?if \(!OwnsFilteredPacket\(\)\) return;/);
assert.match(host, /if \(filterToken\.Length != 0 && kind != "group-catalog"\) return;[\s\S]*?if \(!CaptureProducerCurrent\(sourceSession, sourceView, producer\) \|\| !OwnsFilteredPacket\(\)\) return;\s*await _wsQueue\.EnqueueAsync/,
  'stale filter packets cannot enqueue and are limited to catalog facts');
assert.match(host, /CancelCollectorGroupFilterAsync\(session, discoveryProducer, groupFilter\);[\s\S]*?finally \{ gate\.Release\(\); \}/,
  'the collector gate releases even when the filter operation aborts');
assert.match(host, /AcknowledgeWsCaptureAsync\(request, receipt, timeout\.Token\)[\s\S]{0,540}captureKind = request\.Kind,[\s\S]*?modulePurpose = request\.ModulePurpose,[\s\S]*?scanId = request\.ScanId,[\s\S]*?complete = receipt\.Complete/,
  'receipt notification includes the committed account, purpose, and scan completion boundary');

console.log('WS native group contract: independently authenticated collector DTO/queue/provenance/configuration and safe monitor controls pass');
