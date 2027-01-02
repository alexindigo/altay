export type Appearance = {
  dark: boolean;
  scheme: string;
  signedIn: boolean;
  canvas: string;
  chrome: string;
  header: string | null;
};

/** Installed before any document script. The first renderable frame is observed before it paints. */
export const observeAppearance = `(() => {
  const frames = [];
  let observing = true;
  function beforeFrame() {
    const html = document.documentElement;
    if (document.body && document.styleSheets.length) {
      const header = document.querySelector('.top');
      frames.push({
        dark: html.classList.contains('dark'),
        scheme: html.style.colorScheme,
        signedIn: html.hasAttribute('data-signed-in'),
        canvas: getComputedStyle(document.body).backgroundColor,
        chrome: document.querySelector('meta[name="theme-color"]').content,
        header: header ? getComputedStyle(header).backgroundColor : null,
      });
    }
    if (observing) requestAnimationFrame(beforeFrame);
  }
  window.appearanceFrames = frames;
  window.finishAppearance = () => { observing = false; return frames; };
  requestAnimationFrame(beforeFrame);
})()`;

/** Check every frame, not merely the final state after the session and page have loaded. */
export function appearanceProblems(
  frames: Appearance[],
  dark: boolean,
): string[] {
  if (!frames.length) return ['No pre-paint appearance was observed'];
  return frames.flatMap((frame, index) => {
    const scheme = dark ? 'dark' : 'light';
    const canvas = frame.signedIn
      ? (dark ? 'rgb(0, 20, 52)' : 'rgb(245, 248, 252)')
      : (dark ? 'rgb(11, 23, 40)' : 'rgb(245, 248, 252)');
    const chrome = frame.signedIn
      ? (dark ? '#001638' : '#ffffff')
      : (dark ? '#0b1728' : '#f5f8fc');
    const header = dark ? 'rgb(0, 22, 56)' : 'rgb(255, 255, 255)';
    return frame.dark !== dark || frame.scheme !== scheme ||
        frame.canvas !== canvas || frame.chrome !== chrome ||
        (frame.header !== null && frame.header !== header)
      ? [`Wrong appearance before frame ${index + 1}: ${JSON.stringify(frame)}`]
      : [];
  });
}
