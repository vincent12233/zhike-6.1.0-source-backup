'use strict';

const assert = require('node:assert/strict');

function enableLegacyCollectorInVm(script) {
  // Exercise the retained parser, pagination and packet assembly algorithms
  // on synthetic DOM. The installed script has a fixed false gate.
  const marker = 'const automaticHistoryEnabled = false;';
  assert.equal(script.split(marker).length, 2, 'production collector must have exactly one fixed history gate');
  return script.replace(marker, 'const automaticHistoryEnabled = true;');
}

module.exports = { enableLegacyCollectorInVm };
