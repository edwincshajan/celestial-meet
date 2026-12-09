(function () {
  try {
    var t = localStorage.getItem('cm_theme');
    if (t === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
      var m = document.querySelector('meta[name="theme-color"]');
      if (m) m.setAttribute('content', '#090C14');
    }
  } catch (e) {}
})();
