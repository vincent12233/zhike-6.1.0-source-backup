'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '../..');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const assetsFile = path.resolve(process.argv[2] || path.join(repo, 'desktop/src/Zhike.Desktop/obj/project.assets.json'));
const output = process.argv[3];
const appRoot = path.join(repo, 'resources/app');
const app = readJson(path.join(appRoot, 'package.json'));
const assets = readJson(assetsFile);
const targets = Object.entries(assets.targets).filter(([target]) => target.endsWith('/win-x64'));
assert.equal(targets.length, 1, 'Restore the desktop project for win-x64 before producing the SBOM.');

const [target, packages] = targets[0];
const components = [];
const dependencies = new Map();

function addComponent(ecosystem, name, version, type = 'library', extras = {}) {
  assert.ok(name && version, 'Component name and version are required.');
  const reference = `pkg:${ecosystem}/${name.split('/').map(encodeURIComponent).join('/')}@${encodeURIComponent(version)}`;
  if (!dependencies.has(reference)) {
    dependencies.set(reference, new Set());
    components.push({ type, 'bom-ref': reference, name, version, purl: reference, ...extras });
  }
  return reference;
}

const referenceByName = new Map();
for (const [key, details] of Object.entries(packages)) {
  if (details.type !== 'package') continue;
  const [name, version] = key.split('/');
  const sha512 = assets.libraries[key]?.sha512;
  const metadata = sha512 ? { hashes: [{ alg: 'SHA-512', content: Buffer.from(sha512, 'base64').toString('hex') }] } : {};
  referenceByName.set(name.toLowerCase(), addComponent('nuget', name, version, 'library', metadata));
}
assert.ok(referenceByName.has('microsoft.windowsappsdk'), 'Missing resolved Windows App SDK.');
assert.ok(referenceByName.has('microsoft.web.webview2'), 'Missing resolved WebView2 SDK.');
for (const [key, details] of Object.entries(packages)) {
  const component = referenceByName.get(key.split('/')[0].toLowerCase());
  if (!component) continue;
  for (const name of Object.keys(details.dependencies || {})) {
    const dependency = referenceByName.get(name.toLowerCase());
    assert.ok(dependency, `Unresolved runtime dependency ${name} for ${key}.`);
    dependencies.get(component).add(dependency);
  }
}

const framework = assets.project.frameworks[target.split('/')[0]];
assert.ok(framework, 'Missing restored desktop framework metadata.');
const direct = Object.keys(framework.dependencies).map(name => referenceByName.get(name.toLowerCase())).filter(Boolean);
for (const runtime of framework.downloadDependencies || []) {
  if (!runtime.name.includes('.Runtime.win-x64')) continue;
  const range = /^\[([^,]+), ([^\]]+)\]$/.exec(runtime.version);
  assert.ok(range && range[1] === range[2], `Runtime pack is not pinned: ${runtime.name}`);
  direct.push(addComponent('nuget', runtime.name, range[1], 'framework'));
}

const vendorRoot = path.join(appRoot, 'vendor');
for (const entry of fs.readdirSync(vendorRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const manifest = path.join(vendorRoot, entry.name, 'package.json');
  if (!fs.existsSync(manifest)) continue;
  const vendor = readJson(manifest);
  const licenses = typeof vendor.license === 'string' ? [{ expression: vendor.license }] : undefined;
  direct.push(addComponent('npm', vendor.name, vendor.version, 'library', licenses ? { licenses } : {}));
}
direct.push(addComponent('generic', 'nodejs', process.versions.node, 'framework'));
if (process.versions.sqlite) direct.push(addComponent('generic', 'sqlite', process.versions.sqlite));

const appRef = `pkg:generic/zhike-desktop@${app.version}`;
dependencies.set(appRef, new Set(direct));
const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.6',
  version: 1,
  metadata: {
    component: { type: 'application', 'bom-ref': appRef, name: 'Zhike Desktop', version: app.version, purl: appRef },
    properties: [{ name: 'zhike:scope', value: 'restored-win-x64-packages, runtime-packs, vendored-manifests, build-node' }],
  },
  components: components.sort((left, right) => left['bom-ref'].localeCompare(right['bom-ref'])),
  dependencies: [...dependencies].sort(([left], [right]) => left.localeCompare(right))
    .map(([ref, children]) => ({ ref, dependsOn: [...children].sort() })),
  compositions: [{ aggregate: 'incomplete', assemblies: [appRef] }],
};
const serialized = JSON.stringify(bom, null, 2) + '\n';
if (output) {
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, serialized);
} else {
  process.stdout.write(serialized);
}
