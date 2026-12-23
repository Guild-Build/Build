// Only fragment clearance is measured; CSS owns sticking and normal scrolling.
(() => {
  const header = document.querySelector('.community .site-header');
  if (!header || typeof ResizeObserver !== 'function') return;
  const root = document.documentElement;
  const measure = () => {
    const height = header.getBoundingClientRect().height;
    if (!Number.isFinite(height) || height <= 0) return;
    root.style.setProperty('--community-header-height', `${Math.ceil(height)}px`);
    root.setAttribute('data-community-header-measured', '');
  };
  const observer = new ResizeObserver(measure);
  observer.observe(header, { box: 'border-box' });
  measure();
})();
