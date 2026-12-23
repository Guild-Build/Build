/* BuildGuild · applies the saved Night or Day theme before the page paints. Night is the default. */
try {
  if (localStorage.getItem('bg-theme') === 'day') {
    document.documentElement.dataset.theme = 'day';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#f3f2f2');
  }
} catch (_) {}
