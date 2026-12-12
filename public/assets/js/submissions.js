const picks = [...document.querySelectorAll('.pick')];
const all = document.getElementById('select-all');
const exp = document.getElementById('export');
const base = exp && exp.getAttribute('href');
const selected = () => picks.filter((c) => c.checked).map((c) => c.value);

function sync() {
  if (!all) return;
  const ids = selected();
  all.checked = picks.length > 0 && ids.length === picks.length;
  all.indeterminate = ids.length > 0 && !all.checked;
  document.querySelectorAll('.bulk').forEach((b) => (b.disabled = !ids.length));
  document.getElementById('picked').textContent = ids.length ? `${ids.length} selected` : '';
  exp.textContent = ids.length ? 'Export selected' : 'Export CSV';
  exp.href = ids.length ? `${base}&ids=${ids.join(',')}` : base;
}
all?.addEventListener('change', () => { picks.forEach((c) => (c.checked = all.checked)); sync(); });
picks.forEach((c) => c.addEventListener('change', sync));

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete], .bulk');
  if (!btn) return;
  const action = btn.dataset.action || 'delete';
  const ids = btn.dataset.delete ? [btn.dataset.delete] : selected();
  if (action === 'delete' && !confirm(`Delete ${ids.length} submission(s)? This cannot be undone.`)) return;
  btn.disabled = true;
  try {
    const res = await fetch('/api/submissions/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ids }),
    });
    if (!res.ok) throw new Error();
    if (btn.dataset.next) location.href = btn.dataset.next;
    else location.reload();
  } catch {
    btn.disabled = false;
    alert('That did not work. Please reload and try again.');
  }
});
