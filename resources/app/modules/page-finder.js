(() => {
  'use strict';
  const nav = document.querySelector('#mainNav');
  const input = document.querySelector('#navQuery');
  const clear = document.querySelector('#clearNavQuery');
  const status = document.querySelector('#navMatches');
  let matches = [];
  const preferenceKey = 'zhike.navigation.folded.v1';
  let folded = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey));
    if (Array.isArray(saved)) folded = new Set(saved.filter(value => typeof value === 'string'));
  } catch { /* Navigation remains usable with storage disabled. */ }

  for (const heading of nav.querySelectorAll('.nav-group-label')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = heading.textContent.trim();
    heading.replaceChildren(button);
    button.addEventListener('click', () => {
      const name = button.textContent;
      if (folded.has(name)) folded.delete(name); else folded.add(name);
      try { localStorage.setItem(preferenceKey, JSON.stringify([...folded])); } catch {}
      filterPages();
    });
  }

  function filterPages() {
    const query = input.value.trim().toLocaleLowerCase();
    let group = null;
    const groups = new Set();
    matches = [];
    for (const entry of nav.children) {
      if (entry.classList.contains('nav-group-label')) {
        group = entry;
        group.toggleAttribute('data-filtered-out', Boolean(query));
        const toggle = group.querySelector('button');
        toggle.disabled = Boolean(query);
        toggle.setAttribute('aria-expanded', String(Boolean(query) || !folded.has(group.textContent)));
        continue;
      }
      if (!entry.matches('.nav-item[data-view]')) continue;
      const label = entry.querySelector('span')?.textContent || '';
      const matched = !query || (label + ' ' + (group?.textContent || '')).toLocaleLowerCase().includes(query);
      entry.toggleAttribute('data-filtered-out', !matched);
      entry.toggleAttribute('data-group-folded', !query && folded.has(group?.textContent));
      if (matched && !entry.disabled && entry.getAttribute('aria-disabled') !== 'true' && entry.getClientRects().length) {
        matches.push(entry);
        if (group) groups.add(group);
      }
    }
    for (const group of groups) group.removeAttribute('data-filtered-out');
    clear.hidden = !query;
    status.textContent = query ? (matches.length ? '找到 ' + matches.length + ' 个页面' : '没有匹配页面') : '';
  }

  function reset() {
    input.value = '';
    filterPages();
  }

  filterPages();
  input.addEventListener('input', filterPages);
  clear.addEventListener('click', () => { reset(); input.focus(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); reset(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); matches[0]?.focus(); }
    if (event.key === 'Enter' && matches.length === 1) {
      event.preventDefault();
      matches[0].focus();
      matches[0].click();
    }
  });
  nav.addEventListener('click', event => {
    if (input.value && event.target.closest('.nav-item')) reset();
  });
})();
