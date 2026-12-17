import {createContext, useCallback, useContext, useEffect, useState} from 'react';
import {Theme} from '@astryxdesign/core/theme';
import {themes, defaultThemeSlug, themeModes} from '../astryx-themes.js';
import {getThemeSlug, setThemeSlug} from './theme-store.js';

const ThemeContext = createContext({slug: defaultThemeSlug, setSlug: () => {}});

export function useTheme() {
  return useContext(ThemeContext);
}

// Full-theme support: any slug in astryx-themes.js (all 7 bundled themes).
// Stored choice wins; until storage resolves, render nothing to avoid a
// wrong-theme flash (storage read is local and fast).
export default function ThemeProvider({children}) {
  const [slug, setSlugState] = useState(null);

  useEffect(() => {
    let live = true;
    getThemeSlug(defaultThemeSlug).then((stored) => {
      if (live) setSlugState(themes[stored] ? stored : defaultThemeSlug);
    });
    return () => {
      live = false;
    };
  }, []);

  const setSlug = useCallback((next) => {
    setSlugState(next);
    setThemeSlug(next);
  }, []);

  if (!slug) return null;
  return (
    <ThemeContext.Provider value={{slug, setSlug}}>
      <Theme theme={themes[slug]} mode={themeModes?.[slug] ?? 'system'}>
        {children}
      </Theme>
    </ThemeContext.Provider>
  );
}
