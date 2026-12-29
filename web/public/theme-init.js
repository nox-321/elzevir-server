/*
 * Pose le thème avant le premier affichage. Script classique et bloquant, servi par
 * l'application : la politique de sécurité du contenu interdit les scripts en ligne.
 * Clé et valeurs partagées avec src/theme.ts, qui prend le relais ensuite.
 */
(function () {
  var choice = null;
  try {
    choice = window.localStorage.getItem('elzevir.theme');
  } catch (error) {
    // localStorage indisponible : on suit le système.
  }
  var dark = choice === 'dark' || (choice !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  var theme = dark ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', meta.getAttribute('data-' + theme) || '');
  // Android seulement, voir src/theme.ts.
  var manifest = document.querySelector('link[rel="manifest"]');
  if (manifest && /Android/.test(navigator.userAgent)) {
    var href = manifest.getAttribute('data-' + (choice === 'dark' || choice === 'light' ? choice : 'system'));
    if (href && href !== manifest.getAttribute('href')) manifest.setAttribute('href', href);
  }
})();
