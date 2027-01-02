// The one owner of the theme. A file of its own, before the stylesheet, so that the page never flashes in the wrong one.
// The choice is stored, never what the system answered.
(function theme() {
  const key = 'altay-theme';
  const choices = ['system', 'light', 'dark'];
  const system = matchMedia('(prefers-color-scheme: dark)');
  let choice = 'system';
  let signedIn = false;
  try {
    const stored = localStorage.getItem(key);
    if (choices.includes(stored)) choice = stored;
  } catch {
    // Storage is blocked: follow the system.
  }

  function apply() {
    const dark = choice === 'dark' || (choice === 'system' && system.matches);
    const html = document.documentElement;
    html.classList.toggle('dark', dark);
    html.toggleAttribute('data-signed-in', signedIn);
    html.style.colorScheme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = signedIn
      ? (dark ? '#001638' : '#ffffff')
      : (dark ? '#0b1728' : '#f5f8fc');
  }

  function choose(value) {
    if (!choices.includes(value)) return;
    choice = value;
    try {
      localStorage.setItem(key, value);
    } catch {
      // It lasts until the page is closed.
    }
    apply();
  }

  function surface(value) {
    signedIn = value;
    apply();
  }

  globalThis.altayTheme = { current: () => choice, choose, surface };
  apply();
  system.addEventListener('change', apply);
})();
