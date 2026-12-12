(() => {
  const api = async (url, body = {}) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch { /* non-JSON error */ }
    if (!res.ok || !json || json.status === false) throw new Error(json?.data?.message || 'Something went wrong. Please try again.');
    return json.data;
  };
  const show = (el, text, ok) => { if (el) { el.textContent = text; el.className = `wh-msg ${ok ? 'ok' : 'err'}`; } };
  const formBody = (form) => Object.fromEntries(new FormData(form).entries());
  const topMsg = () => document.getElementById('top-msg');

  // Create
  const create = document.getElementById('create-webhook');
  document.getElementById('toggle-create')?.addEventListener('click', () => { create.hidden = !create.hidden; if (!create.hidden) create.querySelector('input')?.focus(); });
  document.getElementById('cancel-create')?.addEventListener('click', () => (create.hidden = true));
  create?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = create.querySelector('.wh-msg'); const btn = create.querySelector('[type=submit]');
    btn.disabled = true; show(msg, 'Creating…', true);
    try { location.href = (await api('/api/webhooks', formBody(create))).redirect; }
    catch (err) { show(msg, err.message, false); btn.disabled = false; }
  });

  // Edit
  const edit = document.getElementById('edit-webhook');
  edit?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = edit.querySelector('.wh-msg'); const btn = edit.querySelector('[type=submit]');
    btn.disabled = true; show(msg, 'Saving…', true);
    try { show(msg, (await api(`/api/webhooks/${edit.dataset.hook}`, formBody(edit))).message, true); }
    catch (err) { show(msg, err.message, false); }
    btn.disabled = false;
  });

  // Secret
  const secretEl = document.getElementById('secret-value');
  const hookId = document.querySelector('[data-hook]')?.dataset.hook;
  let revealed = false;
  const reveal = document.getElementById('reveal-secret');
  reveal?.addEventListener('click', () => {
    revealed = !revealed;
    secretEl.textContent = revealed ? secretEl.dataset.secret : 'whsec_••••••••••••••••••••';
    reveal.textContent = revealed ? 'Hide' : 'Reveal';
  });
  document.getElementById('copy-secret')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(secretEl.dataset.secret); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1500); }
    catch { prompt('Copy this secret:', secretEl.dataset.secret); }
  });
  document.getElementById('rotate-secret')?.addEventListener('click', async () => {
    if (!confirm('Rotate the signing secret? Requests signed with the old secret will stop verifying as soon as you rotate.')) return;
    try {
      const d = await api(`/api/webhooks/${hookId}/rotate-secret`);
      secretEl.dataset.secret = d.secret; revealed = true; secretEl.textContent = d.secret; reveal.textContent = 'Hide';
      show(topMsg(), d.message, true);
    } catch (err) { show(topMsg(), err.message, false); }
  });

  // Actions (test, enable/disable, delete, resend, details)
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-test],[data-toggle-status],[data-delete-hook],[data-resend],[data-details]');
    if (!t) return;

    if (t.hasAttribute('data-details')) {
      const row = t.closest('tr').nextElementSibling; row.hidden = !row.hidden;
      t.textContent = row.hidden ? 'Details' : 'Hide'; return;
    }
    const id = t.dataset.test || t.closest('[data-hook]')?.dataset.hook;
    t.disabled = true;
    const label = t.textContent;
    try {
      if (t.dataset.test) {
        t.textContent = 'Sending…';
        const r = await api(`/api/webhooks/${id}/test`);
        const text = r.ok ? `Test delivered (HTTP ${r.status}, ${r.duration_ms} ms).` : `Test failed: ${r.error}`;
        if (topMsg()) show(topMsg(), text, r.ok); else alert(text);
        if (document.querySelector('.wh-log')) setTimeout(() => location.reload(), r.ok ? 900 : 1800);
      } else if (t.dataset.toggleStatus) {
        await api(`/api/webhooks/${id}/status`, { enabled: t.dataset.toggleStatus === 'enable' }); location.reload(); return;
      } else if (t.hasAttribute('data-delete-hook')) {
        if (!confirm('Delete this webhook and its delivery history? This cannot be undone.')) { t.disabled = false; return; }
        location.href = (await api(`/api/webhooks/${id}/delete`)).redirect; return;
      } else if (t.dataset.resend) {
        await api(`/api/webhooks/${id}/deliveries/${t.dataset.resend}/resend`);
        t.textContent = 'Queued'; setTimeout(() => location.reload(), 1500); return;
      }
    } catch (err) { if (topMsg()) show(topMsg(), err.message, false); else alert(err.message); }
    t.disabled = false; t.textContent = label;
  });
})();
