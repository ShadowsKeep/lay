// Sets dark or light before the first paint (no flash of the wrong one). The same rules as pickTheme in src/host.ts.
(function () {
  var theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  var q = new URLSearchParams(location.search);
  // lay's own window hands over what was saved on its other page: keepInApp in src/desktop.ts
  if (window.layDesktop && q.has('kept')) {
    try {
      var kept = JSON.parse(q.get('kept'));
      ['lay.settings', 'lay.sizes', 'lay.commands'].forEach(function (key) {
        if (typeof kept[key] === 'string') localStorage.setItem(key, kept[key]);
      });
      if (typeof kept['lay.settings'] === 'string') {
        var chosen = JSON.parse(kept['lay.settings'])['workbench.colorTheme'];
        if (chosen === 'light' || chosen === 'dark') localStorage.setItem('lay.theme', chosen);
        else localStorage.removeItem('lay.theme');
      }
    } catch (e) {}
    history.replaceState(null, '', location.pathname + location.hash);
  }
  try {
    var saved = localStorage.getItem('lay.theme');
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch (e) {}
  var editor = q.get('host') === 'vscode' && q.get('theme');
  if (editor === 'light' || editor === 'dark') theme = editor;
  document.documentElement.setAttribute('data-theme', theme);
})();
