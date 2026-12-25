/**
 * SafePune — what the root layout (a server component) needs of the theme
 * FILE: apps/web/lib/theme-script.ts
 *
 * Kept apart from lib/theme.ts, which uses a React client hook.
 */

export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'sp-theme';
export const LIGHT_QUERY = '(prefers-color-scheme: light)';

/** Browser UI colour: --canvas of each theme (a <meta> tag cannot read it). */
export const THEME_COLOR: Record<Theme, string> = { dark: '#0E1117', light: '#F7F5F8' };

/**
 * Runs before first paint. Keep it in step with readChoice() and resolve() in
 * lib/theme.ts. One plain string on purpose, with the key and the query typed
 * out: the production minifier drops characters when it joins template strings.
 */
export const THEME_SCRIPT = "(function(){var c=null;try{c=localStorage.getItem('sp-theme')}catch(e){}if(c!=='light'&&c!=='dark')c=matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';document.documentElement.setAttribute('data-theme',c)})()";
