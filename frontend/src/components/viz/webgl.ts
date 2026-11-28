/** True when the browser can create a WebGL context (globe, star map, 足迹 map). */
export const canWebGL = () => {
  if (typeof window === 'undefined' || (typeof WebGL2RenderingContext === 'undefined' && typeof WebGLRenderingContext === 'undefined')) return false;
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') ?? c.getContext('webgl')); } catch { return false; }
};
