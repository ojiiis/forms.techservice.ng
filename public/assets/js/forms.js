document.getElementById('search-form').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll('.form-item').forEach((c) => (c.hidden = !c.dataset.search.includes(q)));
});
document.addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  const del = e.target.closest('[data-remove]');
  if (copy) {
    try {
      await navigator.clipboard.writeText(copy.dataset.copy);
      const label = copy.textContent;
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = label), 1500);
    } catch { prompt('Copy this:', copy.dataset.copy); }
  }
  if (del && confirm(`Delete "${del.dataset.label}" and all its submissions? This cannot be undone.`)) {
    const res = await fetch(`/api/forms/${del.dataset.remove}/delete`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (res.ok) del.closest('.form-item').remove();
    else alert('Delete failed. Please try again.');
  }
});
