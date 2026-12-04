document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.copy-key').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = document.getElementById('apiKeyDisplay');
      const text = (code && code.textContent || '').trim();
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const original = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-check"></i> Copied';
        setTimeout(() => { btn.innerHTML = original; }, 1500);
      } catch {
        alert('Copy failed. Select the key manually.');
      }
    });
  });
});
