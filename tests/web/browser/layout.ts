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
    if (el.matches('.brand, .tab')) {
      const text = document.createRange();
      const nodes = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      for (const node of nodes) {
        text.selectNodeContents(node);
        const lines = [...text.getClientRects()];
        if (lines.length !== 1) problems.push('Broken into lines: ' + label(el));
        if (lines.some((line) => Math.abs((line.top + line.bottom) / 2 - (box.top + box.bottom) / 2) > 2)) problems.push('Text not centered: ' + label(el));
      }
      for (const icon of el.querySelectorAll('.icon')) {
        if (!seen(icon)) continue;
        const part = icon.getBoundingClientRect();
        if (Math.abs(part.top + part.bottom - box.top - box.bottom) > 1) problems.push('Icon not centered: ' + label(el));
      }
    }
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

/** An open account menu intentionally overlays the page, but its own controls must fit and win hit testing. */
export const accountProblems = `(() => {
  const menu = document.querySelector('.account[open] .menu');
  if (!menu) return ['Account menu is not open'];
  const problems = [];
  const box = menu.getBoundingClientRect();
  if (box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight) problems.push('Account menu outside viewport');
  const controls = [...menu.querySelectorAll('a,button,select')].filter((el) => el.checkVisibility());
  for (const el of controls) {
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
    if (hit !== el && !el.contains(hit)) problems.push('Covered menu control: ' + el.textContent);
    if (b.left < box.left || b.right > box.right || b.top < box.top || b.bottom > box.bottom) problems.push('Clipped menu control: ' + el.textContent);
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i].getBoundingClientRect(), b = controls[j].getBoundingClientRect();
      if (Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 &&
          Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1) problems.push('Overlapping menu controls');
    }
  }
  return problems;
})()`;

/**
 * What stands in a field has the same distance to its edge on all sides, and a long text ends before the arrow. An arrow
 * of the browser counts as standing at the edge: it ignores the padding. Also those in a closed menu.
 */
export const fieldProblems = `(() => {
  const problems = [];
  const px = (style, name) => parseFloat(style[name]);
  const closed = [...document.querySelectorAll('details:not([open])')];
  for (const el of closed) el.open = true;
  for (const el of document.querySelectorAll('input:not([type=radio], [type=checkbox]), select, textarea')) {
    if (!el.checkVisibility()) continue;
    const style = getComputedStyle(el), box = el.getBoundingClientRect();
    const field = (el.closest('.frame') ?? el).getBoundingClientRect();
    // The scroll bar and the handle of a text area lie beside its padding.
    const room = (side) => px(style, 'border' + side + 'Width') + (el.matches('textarea') ? 0 : px(style, 'padding' + side));
    const inside = { left: box.left + room('Left'), right: box.right - room('Right'), top: box.top + room('Top'), bottom: box.bottom - room('Bottom') };
    const arrow = el.parentElement.querySelector(':scope > .icon path:not([stroke=none])')?.getBoundingClientRect();
    if (el.matches('select')) {
      const textEnds = inside.right;
      const line = arrow ? px(getComputedStyle(el.nextElementSibling), 'strokeWidth') * el.nextElementSibling.getScreenCTM().a / 2 : 0;
      const own = style.appearance === 'none' && arrow;
      inside.right = own ? arrow.right + line : box.right - px(style, 'borderRightWidth');
      if (own && textEnds > arrow.left - line) problems.push((el.name || el.id) + ': the text runs under the arrow');
      if (own && Math.abs(arrow.top + arrow.bottom - field.top - field.bottom) > 1) problems.push((el.name || el.id) + ': the arrow is not in the middle');
    }
    const sides = [inside.left - field.left, field.right - inside.right, inside.top - field.top, field.bottom - inside.bottom];
    if (sides.some((side) => Math.abs(side - sides[0]) > 0.5)) {
      problems.push((el.name || el.id) + ': left, right, top, bottom are ' + sides.map((side) => side.toFixed(1)).join(', '));
    }
  }
  for (const el of closed) el.open = false;
  return problems;
})()`;

/** Buttons, marked tabs and initials: the same distance left and right, and never next to nothing. */
export const edgeProblems = `(() => {
  const problems = [];
  for (const el of document.querySelectorAll('button:not(.plain), .primary, .secondary, .danger, .tab, .station, .avatar')) {
    if (!el.checkVisibility()) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const parts = [...range.getClientRects(), ...[...el.querySelectorAll('svg')].map((svg) => svg.getBoundingClientRect())].filter(({ width }) => width);
    const box = el.getBoundingClientRect();
    const left = Math.min(...parts.map((part) => part.left)) - box.left, right = box.right - Math.max(...parts.map((part) => part.right));
    if (el.matches('.signed-in .tab')) {
      if (Math.abs(left) > 1 || Math.abs(right) > 1) problems.push('Tab content edges: ' + el.textContent);
      const underline = getComputedStyle(el, '::after');
      if (el.hasAttribute('aria-current') && (underline.left !== '0px' || underline.right !== '0px' || underline.height !== '2px')) problems.push('Tab underline: ' + el.textContent);
      continue;
    }
    if (Math.abs(left - right) > 1 || Math.min(left, right) < 5) problems.push(el.className + ' "' + el.textContent.trim() + '": left ' + left.toFixed(1) + ', right ' + right.toFixed(1));
  }
  // An arrow without empty room beside it, so that it ends where the line or the field wants it to end.
  for (const svg of document.querySelectorAll('.account summary .icon, .back > .icon, a:not([class]) > .icon, .frame > .icon')) {
    if (!svg.checkVisibility()) continue;
    const box = svg.getBoundingClientRect();
    if (svg.matches('.profile > .ridge-icon')) {
      const profile = svg.parentElement.getBoundingClientRect();
      if (svg.getAttribute('viewBox') !== '0 0 24 24' || box.width !== 15 || box.height !== 20 || Math.abs(box.top + box.bottom - profile.top - profile.bottom) > 1) problems.push('Ridgeline caret box or center');
      continue;
    }
    const drawn = [...svg.querySelectorAll('path:not([stroke=none])')].map((path) => path.getBoundingClientRect());
    const line = parseFloat(getComputedStyle(svg).strokeWidth) * svg.getScreenCTM().a / 2;
    const left = Math.min(...drawn.map((part) => part.left)) - line - box.left, right = box.right - Math.max(...drawn.map((part) => part.right)) - line;
    if (Math.max(Math.abs(left), Math.abs(right)) > 0.5) problems.push('Room beside an arrow: left ' + left.toFixed(1) + ', right ' + right.toFixed(1));
  }
  return problems;
})()`;
