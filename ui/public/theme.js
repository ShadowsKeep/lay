// Apply the saved theme before first paint (no flash of the wrong theme).
try {
  var t = localStorage.getItem('lay.theme');
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
} catch (e) {}
