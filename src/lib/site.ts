/**
 * Endereço público do blog, sem barra no final. Fonte única para canonical,
 * sitemap, RSS, links do LinkedIn e servidor local.
 *
 * index.html, public/robots.txt e supabase/functions/_shared/guard.ts não
 * conseguem importar daqui. O teste site.test.ts falha se algum divergir.
 */
export const SITE_URL = "https://blog.leonardodebs.dev";
