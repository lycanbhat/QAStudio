// Shared header for every demo page.
document.body.insertAdjacentHTML(
  'afterbegin',
  `<header><strong>QA Demo</strong><nav class="links" aria-label="Main">
    <a href="/">Playground</a><a href="/login.html">Login</a><a href="/form.html">Form</a>
    <a href="/table.html">Table</a><a href="/modal.html">Modal</a><a href="/second.html" data-testid="nav-second">Second page</a>
    <a href="/frames.html">Frames</a>
  </nav></header>`,
);
