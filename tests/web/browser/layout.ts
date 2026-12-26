// Whether anything on the page is cut off, runs out of it, or lies on top of something else. Runs in the page.
export const layoutProblems = `(() => {
  const problems = [];
  const seen = (el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest('.sr, .scene');
  const label = (el) => el.tagName.toLowerCase() + '.' + el.className + ' "' + (el.textContent || el.name || '').trim().slice(0, 40) + '"';
  const wide = document.documentElement.scrollWidth - innerWidth;
  if (wide > 0) problems.push('The page is ' + wide + ' px too wide');
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('svg') || !seen(el)) continue;
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (box.left < -0.5 || box.right > innerWidth + 0.5) problems.push('Outside: ' + label(el));
    if (el.matches('.brand, .tab') && box.height > 50) problems.push('Broken into lines: ' + label(el));
    if (el.matches('input, select, textarea, .account .name')) continue;
    if (getComputedStyle(el).display !== 'inline' && el.scrollWidth > el.clientWidth + 1 && el.clientWidth) problems.push('Cut or spilling: ' + label(el));
  }
  const boxes = [...document.querySelectorAll('a, button, input, select, textarea, summary, h1, h2, h3, p, .identity, .value, .end, .station, .tile, .avatar')]
    .filter(seen).flatMap((el) => [...el.getClientRects()].map((box) => ({ el, box })));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const width = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const height = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (width > 1 && height > 1) problems.push('Overlap: ' + label(a.el) + ' and ' + label(b.el));
    }
  }
  return [...new Set(problems)].slice(0, 12);
})()`;

/** The parts of each row and each head share one middle line, or, on a phone, the action has the row's middle. */
export const middleProblems = `(() => {
  const middle = (el) => { const box = el.getBoundingClientRect(); return box.top + box.height / 2; };
  return [...document.querySelectorAll('.row')].flatMap((row) => {
    const parts = [...row.children].filter((el) => innerWidth > 780 || el.matches('.end'));
    const inner = middle(row) - 0.5;
    return parts.filter((el) => Math.abs(middle(el) - inner) > 1).map((el) => 'Not in the middle: ' + el.textContent.slice(0, 40));
  });
})()`;

/** iOS zooms into a field with smaller text and does not zoom back. Also those that are closed or hidden now. */
export const smallFields =
  `[...document.querySelectorAll('input, select, textarea')]
  .map((field) => [field.name || field.id, parseFloat(getComputedStyle(field).fontSize)])
  .filter(([, size]) => !(size >= 16))
  .map(([name, size]) => name + ' has ' + size + ' px')`;
