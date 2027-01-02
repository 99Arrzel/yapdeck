import '../../index.ts';

// Safari shrinks the visual viewport, not the layout viewport, for the keyboard.
const viewport = window.visualViewport;
if (viewport) {
  const style = document.documentElement.style;
  const resize = () => {
    if (viewport.scale !== 1) return;
    style.setProperty('--app-height', `${viewport.height}px`);
    style.setProperty('--app-top', `${Math.max(0, viewport.offsetTop)}px`);
  };
  viewport.addEventListener('resize', resize);
  viewport.addEventListener('scroll', resize);
  resize();
}
