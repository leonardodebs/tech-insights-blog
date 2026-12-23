import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { SITE_URL } from "../lib/site";

const ler = (arquivo: string) => fs.readFileSync(path.resolve(process.cwd(), arquivo), "utf-8");

describe("endereço público do site", () => {
  it("não termina em barra, porque os links são montados com /posts/...", () => {
    expect(SITE_URL).toMatch(/^https:\/\/[^/]+(\/.*[^/])?$/);
  });

  it("o base do Vite corresponde ao caminho do endereço", () => {
    const base = ler("vite.config.ts").match(/base: '([^']+)'/)?.[1];
    expect(base).toBe(new URL(`${SITE_URL}/`).pathname);
  });

  it("index.html usa o endereço em canonical, og e twitter", () => {
    const html = ler("index.html");
    expect(html).toContain(`<link rel="canonical" href="${SITE_URL}/" />`);
    for (const p of ["og:url", "twitter:url"]) {
      expect(html).toContain(`<meta property="${p}" content="${SITE_URL}/" />`);
    }
    for (const p of ["og:image", "twitter:image"]) {
      expect(html).toContain(`<meta property="${p}" content="${SITE_URL}/og/default.png" />`);
    }
  });

  it("robots.txt aponta para o sitemap no mesmo endereço", () => {
    expect(ler("public/robots.txt")).toContain(`Sitemap: ${SITE_URL}/sitemap-posts.xml`);
  });

  it("o CORS das Edge Functions libera a origem do site", () => {
    expect(ler("supabase/functions/_shared/guard.ts")).toContain(
      `const ALLOWED_ORIGIN = "${new URL(SITE_URL).origin}";`,
    );
  });
});
