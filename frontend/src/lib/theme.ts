/** Where an explicit light/dark choice is kept. With nothing stored, the page follows the device setting. */
export const THEME_KEY = "paritypilot.theme";

/**
 * Runs in <head> before the first paint so a stored choice never flashes the other theme.
 * The security policy allows exactly this text by its hash (see proxy.ts), so it must stay a fixed string.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}})()`;
