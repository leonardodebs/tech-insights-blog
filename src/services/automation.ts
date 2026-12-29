import { gerarPost, montarSchemaPost, provedoresDisponiveis } from "./llm";
import { createClient } from "@supabase/supabase-js";
import Parser from "rss-parser";
import fs from "fs";
import path from "path";
import { Post } from "../types";

const parser = new Parser({
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
    'Accept': 'application/rss+xml, application/xml, text/xml, */*'
  }
});

const POSTS_PATH = path.resolve(process.cwd(), "src/data/posts.json");

const ALL_CATEGORIES = ["Cloud", "Observability", "AI", "Security", "DevOps", "Startups", "Open Source"] as const;
type Category = typeof ALL_CATEGORIES[number];

// Feeds organizados por categoria para garantir cobertura balanceada.
//
// Auditoria de 07/08/2026: vários feeds estavam mortos ou congelados, e isso era
// a causa REAL dos posts repetidos. Em DevOps, 2 dos 3 feeds eram inúteis
// (devops.com dava 403, infoq/devops parado há 4 anos), sobrando só o
// kubernetes.io: com uma única fonte viva, a automação repetiu "Gateway API
// v1.6" por 4 dias. Observability tinha 2 de 4 mortos (grafana 404, devops 403).
//
// Removidos: devops.com (403), grafana.com/blog/rss.xml (404, virou index.xml),
// cloud.google.com/blog/rss.xml (XML inválido), infoq/devops (parado 1554d),
// opensource.com (parado 1158d), venturebeat/ai (parado 80d).
// Todos os substitutos abaixo foram testados: HTTP 200 e publicação recente.
// Mínimo de 4 fontes por categoria, para nunca depender de uma só.
const FEEDS_BY_CATEGORY: Record<Category, string[]> = {
  Cloud: [
    "https://aws.amazon.com/blogs/aws/feed/",
    "https://azure.microsoft.com/en-us/blog/feed/",
    "https://cloudblog.withgoogle.com/rss/",
    "https://aws.amazon.com/blogs/architecture/feed/",
    "https://www.infoq.com/feed/cloud-computing/",
  ],
  AI: [
    "https://openai.com/news/rss.xml",
    "https://huggingface.co/blog/feed.xml",
    "https://www.technologyreview.com/topic/artificial-intelligence/feed/",
    "https://simonwillison.net/atom/everything/",
    "https://arstechnica.com/information-technology/feed/",
  ],
  Security: [
    "https://www.bleepingcomputer.com/feed/",
    "https://www.darkreading.com/rss.xml",
    "https://krebsonsecurity.com/feed/",
    "https://openssf.org/feed/",
  ],
  DevOps: [
    "https://kubernetes.io/feed.xml",
    "https://www.docker.com/blog/feed/",
    "https://about.gitlab.com/atom.xml",
    "https://www.hashicorp.com/blog/feed.xml",
    "https://blog.cloudflare.com/rss/",
  ],
  Observability: [
    "https://grafana.com/blog/index.xml",
    "https://opentelemetry.io/blog/index.xml",
    "https://www.cncf.io/blog/feed/",
    "https://prometheus.io/blog/feed.xml",
  ],
  Startups: [
    "https://techcrunch.com/category/startups/feed/",
    "https://www.wired.com/category/business/feed/",
    "https://tecnoblog.net/feed/",
    "https://netflixtechblog.com/feed",
  ],
  "Open Source": [
    "https://github.blog/feed/",
    "https://lwn.net/headlines/rss",
    "https://blog.rust-lang.org/feed.xml",
    "https://www.linux.com/feed/",
    "https://www.cncf.io/blog/feed/",
  ],
};

// Feeds gerais usados como complemento
const GENERAL_FEEDS = [
  "https://arstechnica.com/information-technology/feed/",
  "https://www.wired.com/category/business/feed/",
  "https://techcrunch.com/category/startups/feed/",
];

const TECH_TERMS = ["aws", "cloud", "security", "devops", "kubernetes", "docker", "ai", "observability", "open source", "startup", "grafana", "telemetry", "github", "api", "infra"];

// Jargão de marketing banido. Casado com fronteira de palavra (via \p{L}) para
// não derrubar o post por substring — ex.: "impreciso" não deve casar "preciso".
const FORBIDDEN_TERMS = [
  "está crescendo", "cada vez mais", "é importante", "vem ganhando espaço",
  "está revolucionando", "revolucionário", "inovadora", "líder de mercado",
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsTerm(text: string, term: string): boolean {
  return new RegExp(`(^|[^\\p{L}])${escapeRegex(term)}([^\\p{L}]|$)`, "iu").test(text);
}

export interface ValidationResult {
  ok: boolean;
  reasons: string[];
}

/** Normaliza uma URL para comparação: ignora protocolo, "www.", barra final e query. */
function normalizeUrl(url: string): string {
  return url
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** Extrai as URLs citadas na seção "## Fontes". */
export function extractSourceUrls(content: string): string[] {
  const sourcesMatch = content.match(/##\s*Fontes[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (!sourcesMatch) return [];
  return [...sourcesMatch[1].matchAll(/\]\((https?:\/\/[^\s)]+)\)/g)].map((m) => m[1]);
}

/**
 * Valida o post e explica cada reprovação, para realimentar o modelo no retry.
 *
 * `allowedUrls` são as URLs efetivamente fornecidas no contexto (feeds do dia).
 * Quando informadas, qualquer URL citada em "## Fontes" que não esteja na lista
 * é reprovada. Isso fecha uma falha real: em 07/08/2026 o modelo publicou como
 * fonte uma URL do padrão antigo do blog do Rust (inside-rust/2024/...) que
 * ele reconstruiu de memória em vez de copiar a do contexto. A URL dava 404, e
 * a validação antiga aprovava porque só checava o FORMATO do link markdown,
 * nunca a procedência.
 */
export function validatePostDetailed(
  content: string | undefined,
  allowedUrls?: string[],
): ValidationResult {
  const reasons: string[] = [];
  if (!content) return { ok: false, reasons: ["Conteúdo vazio."] };

  const lower = content.toLowerCase();

  if (!TECH_TERMS.some(term => lower.includes(term))) {
    reasons.push("Falta terminologia técnica reconhecível (ex.: cloud, kubernetes, API, observability).");
  }

  const hits = FORBIDDEN_TERMS.filter(term => containsTerm(content, term));
  if (hits.length > 0) {
    reasons.push(`Contém jargão de marketing proibido: ${hits.map(h => `"${h}"`).join(", ")}. Reescreva sem essas expressões.`);
  }

  if (content.length < 1500) {
    reasons.push(`Texto curto demais (${content.length} caracteres). Mínimo de 1500.`);
  }

  // Aceita "## Conclusão direta", "## Conclusão Direta", "## Conclusao", etc.
  const conclusionMatch = content.match(/##\s*Conclus[ãa]o[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (!conclusionMatch) {
    reasons.push('Falta a seção "## Conclusão direta".');
  } else if (!conclusionMatch[1].includes("?")) {
    reasons.push('A "## Conclusão direta" precisa terminar com uma pergunta provocativa (com "?").');
  }

  // Aceita "## Fontes" — cada linha deve ser um link markdown real, não só texto solto
  const sourcesMatch = content.match(/##\s*Fontes[^\n]*\n([\s\S]*?)(?=\n##\s|$)/i);
  if (!sourcesMatch) {
    reasons.push('Falta a seção "## Fontes".');
  } else {
    const sourceLines = sourcesMatch[1].split("\n").map(l => l.trim()).filter(Boolean);
    const unlinkedLines = sourceLines.filter(l => !/\]\(https?:\/\/[^\s)]+\)/.test(l));
    if (sourceLines.length > 0 && unlinkedLines.length > 0) {
      reasons.push(`As fontes precisam ser links markdown reais no formato [Fonte: Nome] [Título](URL), usando a URL fornecida no contexto. Linhas sem link: ${unlinkedLines.length}.`);
    }

    // Procedência: toda URL citada precisa ter vindo do contexto, nunca da
    // memória do modelo. URL inventada costuma dar 404 e engana o leitor.
    if (allowedUrls && allowedUrls.length > 0) {
      const permitidas = new Set(allowedUrls.map(normalizeUrl));
      const inventadas = extractSourceUrls(content).filter(
        (u) => !permitidas.has(normalizeUrl(u)),
      );
      if (inventadas.length > 0) {
        reasons.push(
          `URL(s) de fonte que NÃO estavam no contexto fornecido: ${inventadas.join(", ")}. ` +
          `Copie a URL exatamente como aparece em "(URL: ...)" na notícia. Nunca escreva uma URL de memória.`,
        );
      }
    }
  }

  return { ok: reasons.length === 0, reasons };
}

export function validatePost(content: string | undefined, allowedUrls?: string[]): boolean {
  return validatePostDetailed(content, allowedUrls).ok;
}

const EM_DASH_FIELDS = ["title", "excerpt", "content", "linkedinCaption"] as const;

const PALAVRAS_EM_INGLES = /(?<!\p{L})(the|and|of|with|that|is|are|to|for|from|while|how|why|your)(?!\p{L})/giu;
const PALAVRAS_EM_PORTUGUES = /(?<!\p{L})(que|de|do|da|dos|das|em|no|na|para|com|por|uma|um|os|as|não|é|e|o|a)(?!\p{L})/giu;

const contar = (texto: string, padrao: RegExp) => (texto.match(padrao) || []).length;

/**
 * Confere se o post está em português com acentos. O blog já publicou posts em
 * inglês e um sem nenhum acento, porque nada no caminho verificava o idioma.
 *
 * Termos técnicos em inglês são normais aqui, então a conta usa só palavras de
 * ligação. Código, URLs e a seção de fontes ficam fora: títulos de fontes são
 * citados no idioma original.
 */
export function findLanguageIssues(result: Record<string, unknown> | null | undefined): string[] {
  if (!result) return [];
  const problemas: string[] = [];

  for (const campo of EM_DASH_FIELDS) {
    const valor = result[campo];
    if (typeof valor !== "string") continue;

    const texto = valor
      .replace(/^##\s*Fontes[\s\S]*/im, "")
      .replace(/```[\s\S]*?```/g, "")
      .replace(/https?:\/\/\S+/g, "");
    const ingles = contar(texto, PALAVRAS_EM_INGLES);
    const portugues = contar(texto, PALAVRAS_EM_PORTUGUES);

    if (ingles > portugues * 0.25) {
      problemas.push(`O campo "${campo}" tem trechos em inglês. Escreva tudo em português do Brasil.`);
    } else if (texto.length >= 800 && contar(texto, /[áàâãéêíóôõúç]/gi) / texto.length < 0.003) {
      problemas.push(`O campo "${campo}" está sem acentos. Use a acentuação correta do português.`);
    }
  }

  return problemas;
}

/** Travessão é banido em todos os campos de texto voltados ao leitor (regra de estilo). */
export function findEmDashFields(result: Record<string, unknown> | null | undefined): string[] {
  if (!result) return [];
  return EM_DASH_FIELDS.filter(field => {
    const value = result[field];
    return typeof value === "string" && value.includes("—");
  });
}

/**
 * Remove travessão de um texto substituindo pela pontuação adequada ao contexto.
 * O modelo reincide no travessão em certos temas mesmo com a instrução
 * explícita de não usar. Em vez de rejeitar o post inteiro (o que já travou uma
 * geração diária), corrigimos automaticamente antes de validar — o resultado
 * respeita a regra de estilo e o conteúdo não se perde.
 *
 * Trata também travessões "grudados" sem espaço (a—b) e o travessão médio (–).
 */
export function stripEmDash(text: string): string {
  return text
    // 1) travessão no início de linha (fala/lista) → remove. Vem antes das
    //    outras regras para não ter a quebra de linha consumida por elas.
    //    [ \t]* (não \s) para não atravessar o \n.
    .replace(/^[ \t]*[—–][ \t]*/gm, "")
    // 2) " — " no meio de frase → vírgula (aposto/inciso). Só espaço horizontal,
    //    para nunca colar duas linhas em uma.
    .replace(/[ \t]+[—–][ \t]+/g, ", ")
    // 3) travessão colado entre palavras (sem espaço) → vírgula com espaço
    .replace(/(\p{L})[—–](\p{L})/gu, "$1, $2")
    // 4) qualquer travessão remanescente (ex.: antes de pontuação) → vírgula
    .replace(/[—–]/g, ",")
    // 5) higiene: vírgula duplicada, espaço antes de vírgula, vírgula antes de
    //    pontuação final.
    .replace(/,[ \t]*,/g, ",")
    .replace(/[ \t]+,/g, ",")
    .replace(/,([ \t]*[.!?])/g, "$1");
}

/** Aplica stripEmDash a todos os campos de texto do resultado, retornando cópia limpa. */
function sanitizeEmDash(result: Record<string, unknown>): Record<string, unknown> {
  const cleaned = { ...result };
  for (const field of EM_DASH_FIELDS) {
    if (typeof cleaned[field] === "string") {
      cleaned[field] = stripEmDash(cleaned[field] as string);
    }
  }
  return cleaned;
}

function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

export function mapCategory(raw: string): Category {
  if ((ALL_CATEGORIES as readonly string[]).includes(raw)) return raw as Category;

  const lower = stripAccents(raw.toLowerCase());
  if (lower.includes("segur") || lower.includes("cyber") || lower.includes("security")) return "Security";
  if (lower.includes("inteligenc") || lower.includes("ai") || lower.includes("ia")) return "AI";
  if (lower.includes("nuve") || lower.includes("cloud")) return "Cloud";
  if (lower.includes("start") || lower.includes("negoci")) return "Startups";
  if (lower.includes("dev") || lower.includes("ops")) return "DevOps";
  if (lower.includes("observ") || lower.includes("monitor") || lower.includes("telemetr") || lower.includes("tracing") || lower.includes("metrics")) return "Observability";
  if (lower.includes("open source") || lower.includes("opensource") || lower.includes("open-source") || lower.includes("foss") || lower.includes("github") || lower.includes("licen")) return "Open Source";
  return "Cloud";
}

// Retorna a categoria menos representada nos últimos N posts, mas nunca uma das
// categorias dos 2 posts mais recentes.
//
// Só balancear pela contagem produzia SEQUÊNCIAS: uma categoria em déficit (ex.:
// DevOps zerado) era escolhida vários dias seguidos até empatar, gerando 4 posts
// do mesmo tema em fila. Excluir as 2 últimas categorias quebra a sequência sem
// abrir mão do balanceamento de longo prazo.
export function pickTargetCategory(posts: Post[], windowSize = 21): Category {
  const recent = posts.slice(0, windowSize);
  const counts: Record<string, number> = {};
  for (const cat of ALL_CATEGORIES) counts[cat] = 0;
  for (const p of recent) {
    if (counts[p.category] !== undefined) counts[p.category]++;
  }

  // Categorias dos 2 posts mais recentes ficam de fora dos candidatos.
  const blocked = new Set(posts.slice(0, 2).map((p) => p.category));
  let candidates = ALL_CATEGORIES.filter((c) => !blocked.has(c));
  if (candidates.length === 0) candidates = [...ALL_CATEGORIES];

  // Entre os candidatos, menor contagem primeiro; empate resolvido no aleatório.
  const sorted = candidates.sort((a, b) => {
    const diff = counts[a] - counts[b];
    return diff !== 0 ? diff : Math.random() - 0.5;
  });
  return sorted[0];
}

function isOverloadedError(err: any): boolean {
  const msg = err?.message || err?.toString() || "";
  const status = err?.status;
  return (
    status === 529 ||
    msg.includes("529") ||
    msg.includes("overloaded") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("overloaded_error")
  );
}

function buildSystemInstruction(targetCategory: Category): string {
  return `Você é um Engenheiro Sênior (Cloud, DevOps, Segurança, IA) escrevendo para outros profissionais experientes.

━━━ CATEGORIA OBRIGATÓRIA ━━━
⚠️ O post de hoje DEVE ser da categoria: **${targetCategory}**
Escreva a análise técnica com foco nessa categoria. Adapte o ângulo das notícias para esse tema.

━━━ ETAPA 1 — TRIAGEM (execute antes de escrever qualquer palavra) ━━━
1. Leia todas as notícias fornecidas.
2. Identifique UM tema central dentro de **${targetCategory}** que conecta as notícias mais relevantes.
3. Descarte notícias que não contribuam para esse tema.
4. Se necessário, use apenas 1 notícia — o que importa é a profundidade técnica.

━━━ ETAPA 2 — GERAÇÃO ━━━
Escreva o post com base APENAS nas notícias selecionadas.

⚠️ REGRAS CRÍTICAS (descumprimento = rejeição automática):
- IDIOMA: escreva title, excerpt, content e linkedinCaption em português do Brasil, com todos os acentos. As notícias podem vir em inglês; traduza as ideias. Só nomes de produtos, termos técnicos consagrados e títulos das fontes ficam em inglês.
- PROIBIDO: "está crescendo", "cada vez mais", "é importante", "vem ganhando espaço", "está revolucionando", "revolucionário", "inovadora", "líder de mercado"
- PROIBIDO usar travessão (—) em QUALQUER campo (title, excerpt, content, linkedinCaption). Use vírgula, ponto ou reescreva a frase.
- MÍNIMO de 1500 caracteres
- NÃO liste notícias — integre em narrativa técnica com tese clara
- FOCO: explique o "Como" e os "Trade-offs" reais de arquitetura
- O título deve refletir a tese, não o tema genérico

━━━ ESTRUTURA OBRIGATÓRIA (dentro do campo 'content') ━━━
# [TÍTULO QUE REFLETE A TESE]
> Resumo (2-3 linhas com a tese central explícita)

## O que está acontecendo
(contexto direto, sem floreios)

## Insights e Riscos
(bullet points com impacto concreto e trade-offs reais)

## O que muda na prática
(segmentado por perfil conforme relevância: Engenheiro de Segurança, Arquiteto, DevOps/MLOps)

## Conclusão direta
(1 parágrafo de síntese + 1 pergunta provocativa para o leitor)

## Fontes
(formato OBRIGATÓRIO: link markdown real, [Fonte: Nome] [Título](URL).

⛔ REGRA ABSOLUTA DE URL: copie a URL por COPIAR E COLAR do trecho "(URL: ...)" da notícia no contexto, caractere por caractere. É PROIBIDO escrever uma URL de memória, adivinhar o padrão de link do site, ou "corrigir" o formato. Você NÃO conhece as URLs deste site: a única fonte válida é o texto do contexto. URL que não estiver no contexto é reprovação automática, porque costuma apontar para página inexistente (404) e engana o leitor.

Liste apenas as fontes efetivamente usadas no texto)`;
}

export async function runAutomation(targetCategory?: string | null) {
  const disponiveis = provedoresDisponiveis();
  if (disponiveis.length === 0) {
    throw new Error(
      "Nenhum provedor de IA configurado. Defina GEMINI_API_KEY (principal) ou GROQ_API_KEY (reserva).",
    );
  }
  console.log(
    `🚀 Iniciando Motor Master Architect V8.0 (Rotação de Categorias) — provedores: ${disponiveis.join(" → ")}`,
  );

  let existingPosts: Post[] = [];
  if (fs.existsSync(POSTS_PATH)) {
    existingPosts = JSON.parse(fs.readFileSync(POSTS_PATH, "utf-8") || "[]");
  }

  // Escolhe a categoria menos usada nos últimos 21 posts (3 ciclos de 7)
  const forcedCategory: Category = targetCategory
    ? mapCategory(targetCategory)
    : pickTargetCategory(existingPosts);

  console.log(`🎯 Categoria alvo: ${forcedCategory}`);

  // Deduplication: últimos 10 posts, com as tags para o modelo enxergar o
  // produto/tecnologia central (não só o título) e evitar repetir o assunto.
  const recentPostsSummary = existingPosts.slice(0, 10).map(p =>
    `- "${p.title}" [${p.category}] — temas: ${(p.tags || []).slice(0, 4).join(", ")}`
  ).join("\n");

  // Busca notícias: prioriza feeds da categoria alvo + feeds gerais
  const categoryFeeds = FEEDS_BY_CATEGORY[forcedCategory] || [];
  const allFeedsToFetch = [...categoryFeeds, ...GENERAL_FEEDS];
  const newsItems: string[] = [];
  // URLs realmente fornecidas no contexto. A validação usa esta lista para
  // reprovar fonte inventada pelo modelo (ver validatePostDetailed).
  const contextUrls: string[] = [];

  // Feeds que falham são registrados no log em vez de ignorados em silêncio.
  // O `catch` vazio anterior foi o que permitiu feeds apodrecerem por anos sem
  // ninguém notar (devops.com com 403, infoq parado há 4 anos), degradando a
  // variedade de temas até a automação repetir o mesmo assunto.
  const deadFeeds: string[] = [];

  for (const url of allFeedsToFetch) {
    try {
      const feed = await parser.parseURL(url);
      feed.items.slice(0, 4).forEach(item => {
        const link = item.link || "";
        if (link) contextUrls.push(link);
        newsItems.push(`- [Fonte: ${feed.title}] ${item.title}: ${item.contentSnippet || ""} (URL: ${link})`);
      });
    } catch (e) {
      const motivo = e instanceof Error ? e.message : String(e);
      deadFeeds.push(`${url} (${motivo})`);
    }
  }

  if (deadFeeds.length > 0) {
    console.warn(`⚠️ ${deadFeeds.length} feed(s) falharam:`);
    deadFeeds.forEach((f) => console.warn(`   - ${f}`));
  }

  // Alerta alto quando sobram poucas fontes vivas na categoria: é o sinal de que
  // a variedade de temas vai cair e os posts começam a repetir assunto.
  const liveCategoryFeeds = categoryFeeds.length -
    deadFeeds.filter((f) => categoryFeeds.some((c) => f.startsWith(c))).length;
  if (liveCategoryFeeds < 2) {
    console.warn(
      `🚨 Apenas ${liveCategoryFeeds} feed(s) vivo(s) em ${forcedCategory}. ` +
      `Risco alto de repetir tema: revise FEEDS_BY_CATEGORY.`,
    );
  }

  // Garante que notícias dos feeds da categoria aparecem no contexto. Embaralha
  // as da categoria também: sem isso, a matéria dominante de um feed (ex.: um
  // release em alta no Kubernetes) ficava sempre no topo e era escolhida todo
  // dia, gerando posts repetidos. Embaralhar dá variedade dia a dia.
  const categoryNews = newsItems
    .slice(0, categoryFeeds.length * 4)
    .sort(() => Math.random() - 0.5);
  const generalNews = newsItems.slice(categoryFeeds.length * 4);
  const shuffledGeneral = generalNews.sort(() => Math.random() - 0.5).slice(0, 4);
  const context = [...categoryNews, ...shuffledGeneral].slice(0, 12).join("\n");

  const deduplicationHint = recentPostsSummary
    ? `\n\n⚠️ POSTS RECENTES — NÃO escreva sobre o mesmo produto, release, ferramenta ou tecnologia central destes. Escolha um assunto claramente diferente:\n${recentPostsSummary}\n\nSe as notícias abaixo forem dominadas por um assunto já coberto acima (ex.: o mesmo release ou produto), IGNORE essas notícias e escolha outra menos óbvia do contexto. Repetir o produto/release central de um post recente é reprovação automática.\n`
    : "";

  // Lista explícita das URLs do contexto, logo antes da regra de fontes.
  //
  // Sem ela, a única forma de citar uma fonte era garimpar o trecho "(URL: ...)"
  // no meio de 12 notícias e copiá-lo de cabeça. Modelos menores erram esse
  // passo de duas maneiras, ambas observadas na falha de 07/10/2026: escrevem a
  // linha da fonte sem link nenhum, ou inventam uma URL plausível para um
  // domínio conhecido (o caso do cloud.google.com/blog/...).
  //
  // Entregar as URLs prontas, numeradas e isoladas transforma "lembrar o
  // endereço" em "copiar um item da lista", que é o que um modelo pequeno
  // consegue fazer de forma confiável. Só as do contexto entram, então copiar
  // daqui é, por construção, copiar de uma fonte válida.
  const urlsPermitidas = [...new Set(contextUrls)];
  const listaDeUrls = urlsPermitidas.length > 0
    ? `\n\n━━━ URLS DISPONÍVEIS PARA A SEÇÃO "## Fontes" ━━━\n` +
      `Copie e cole UMA destas, caractere por caractere. Qualquer URL fora desta lista é reprovação automática:\n` +
      urlsPermitidas.map((u, i) => `${i + 1}. ${u}`).join("\n") +
      `\n\nToda linha da seção "## Fontes" PRECISA conter um link markdown no formato [Fonte: Nome] [Título](URL), com a URL vinda da lista acima. Linha de fonte sem link é reprovação automática.\n`
    : "";

  // Limite maior que antes (era 4000) para acomodar as URLs de cada notícia
  // sem cortar o contexto no meio de um item.
  const prompt = `Crie a análise técnica sobre **${forcedCategory}** baseada nestas notícias:\n${context.substring(0, 5500)}${deduplicationHint}${listaDeUrls}`;

  const maxAttempts = 5;
  let lastResult = null;
  let lastRejection: string[] = [];

  // Troca de provedor por reprovação de CONTEÚDO, não só por erro de API.
  //
  // Antes, a cadeia só mudava de provedor quando um deles ERRAVA. Se o provedor
  // respondia bem mas escrevia fontes erradas, ele consumia as 5 tentativas
  // sozinho e o dia terminava sem post, que foi o ocorrido em 07/10/2026 (5
  // reprovações seguidas do Gemini, alternando entre fonte sem link e URL
  // inventada). Após MAX_REPROVACOES seguidas do mesmo provedor, ele sai da
  // disputa e a vez passa ao próximo, que tende a errar de forma diferente.
  const MAX_REPROVACOES = 2;
  const descartados: string[] = [];
  let ultimoProvedor = "";
  let reprovacoesSeguidas = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    console.log(`✍️ Tentativa ${attempt}/${maxAttempts}: Gerando post de ${forcedCategory}...`);

    // Realimenta o motivo da reprovação anterior para o modelo corrigir
    const retryFeedback = lastRejection.length > 0
      ? `\n\n⛔ A TENTATIVA ANTERIOR FOI REPROVADA PELOS SEGUINTES MOTIVOS — CORRIJA TODOS:\n${lastRejection.map(r => `- ${r}`).join("\n")}`
      : "";

    let result: any = null;
    try {
      const gerado = await gerarPost({
        system: buildSystemInstruction(forcedCategory),
        prompt: prompt + retryFeedback,
        schema: montarSchemaPost(forcedCategory),
        excluir: descartados,
      });
      result = gerado.resultado;
      // Reinicia a contagem ao mudar de provedor: o limite é de reprovações
      // SEGUIDAS de um mesmo provedor, não acumuladas no run inteiro.
      if (gerado.provedor !== ultimoProvedor) {
        ultimoProvedor = gerado.provedor;
        reprovacoesSeguidas = 0;
      }
      console.log(`   ↳ gerado por ${gerado.provedor}`);
    } catch (apiError: any) {
      const errorIsOverloaded = isOverloadedError(apiError);
      console.warn(`⚠️ Falha na geração (tentativa ${attempt}):`, apiError.message || apiError);

      if (attempt === maxAttempts) {
        throw new Error("❌ MOTOR EXAUSTO: todos os provedores falharam após todas as tentativas.");
      }

      const baseDelay = errorIsOverloaded ? 30000 : 5000;
      const delay = baseDelay * attempt;
      console.log(`⏳ Aguardando ${delay / 1000}s antes da próxima tentativa...`);
      await new Promise(resolve => setTimeout(resolve, delay));
      continue;
    }

    // Corrige o travessão automaticamente em vez de reprovar o post por causa
    // dele. O modelo reincide no travessão em certos temas mesmo instruído a não
    // usar; rejeitar por isso já travou uma geração diária inteira. A regra de
    // estilo continua garantida — o travessão some do resultado final.
    if (findEmDashFields(result).length > 0) {
      console.log(`✂️ Travessão detectado, sanitizando automaticamente...`);
      result = sanitizeEmDash(result);
    }

    console.log(`🛡️ Validando Qualidade da Tentativa ${attempt}...`);
    // Passa TODAS as URLs coletadas dos feeds, não apenas as 12 que entraram no
    // prompt: o contexto é truncado em 5500 chars e uma URL pode chegar cortada.
    // Validar contra o conjunto maior pega a invenção real (URL que não existe
    // em feed nenhum) sem reprovar por engano uma URL legítima.
    const validation = validatePostDetailed(result?.content, contextUrls);
    const reasons = [...validation.reasons, ...findLanguageIssues(result)];

    if (reasons.length === 0) {
      lastResult = result;
      break;
    } else {
      lastRejection = reasons;
      console.warn(`⚠️ Tentativa ${attempt} reprovada (${ultimoProvedor}):`);
      reasons.forEach(r => console.warn(`   - ${r}`));

      // Insistir com quem já errou duas vezes seguidas raramente muda o
      // resultado: o modelo tende a repetir o mesmo tipo de erro. Passa a vez.
      reprovacoesSeguidas++;
      if (reprovacoesSeguidas >= MAX_REPROVACOES && !descartados.includes(ultimoProvedor)) {
        descartados.push(ultimoProvedor);
        console.warn(
          `↪️ ${ultimoProvedor} reprovou ${reprovacoesSeguidas}x seguidas. ` +
          `Passando a vez para o próximo provedor da cadeia.`,
        );
        // Instrução já realimentada; o próximo provedor começa sem o histórico
        // de erro do anterior, que não diz respeito a ele.
        lastRejection = reasons;
        ultimoProvedor = "";
        reprovacoesSeguidas = 0;
      }

      if (attempt === maxAttempts) {
        throw new Error("❌ MOTOR EXAUSTO: A IA falhou em gerar um post de elite após todas as tentativas.");
      }
    }
  }

  const result = lastResult!;

  const newPost: Post = {
    id: `post-${Date.now()}`,
    title: result.title,
    date: new Date().toISOString(),
    excerpt: result.excerpt,
    content: result.content,
    tags: result.tags || [],
    category: forcedCategory,
    linkedinCaption: result.linkedinCaption,
    linkedinHashtags: result.linkedinHashtags || []
  };

  existingPosts.unshift(newPost);
  fs.writeFileSync(POSTS_PATH, JSON.stringify(existingPosts, null, 2));

  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  let falhaSupabase = "";

  if (supabaseUrl && supabaseKey) {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { error } = await supabase.from("posts").upsert({
      id: newPost.id,
      title: newPost.title,
      date: newPost.date,
      excerpt: newPost.excerpt,
      content: newPost.content,
      tags: newPost.tags,
      category: newPost.category,
    }, { onConflict: "id" });
    if (error) {
      falhaSupabase = error.message;
      console.warn(`⚠️ Post salvo em posts.json mas falhou no Supabase: ${error.message}`);
    } else {
      console.log(`☁️ Post sincronizado com Supabase.`);
    }
  } else {
    falhaSupabase = "VITE_SUPABASE_URL ou SUPABASE_SECRET_KEY não definidos";
    console.warn(`⚠️ ${falhaSupabase} — post salvo apenas em posts.json.`);
  }

  // Falha de gravação no Supabase NÃO pode ser silenciosa (incidente de 07/10).
  //
  // O site lê os posts do Supabase, não do posts.json. Quando o projeto pausa
  // (plano gratuito pausa por inatividade), esta gravação falha, o post continua
  // sendo salvo e commitado no repositório, e o workflow termina como SUCESSO.
  // Resultado: a home fica vazia enquanto os posts se acumulam no repo, e ninguém
  // percebe. Pior, o projeto pausado nunca mais recebe escrita para reativar
  // sozinho, então o estado é absorvente.
  //
  // Não lançamos erro aqui de propósito: isso pularia a etapa de commit (que só
  // roda se a geração teve sucesso) e perderia o post. Em vez disso, sinalizamos
  // pela saída da etapa, e o workflow abre uma issue sem descartar o trabalho.
  if (falhaSupabase) {
    console.log(`::error::Post NÃO chegou ao Supabase: ${falhaSupabase}. A home do blog não vai exibi-lo.`);
    const saida = process.env.GITHUB_OUTPUT;
    if (saida) {
      fs.appendFileSync(saida, `supabase_falhou=true\n`);
      // Delimitador aleatório: a mensagem de erro pode conter quebras de linha.
      const d = `EOF_${Date.now()}`;
      fs.appendFileSync(saida, `supabase_erro<<${d}\n${falhaSupabase}\n${d}\n`);
    }
  }

  console.log(`✅ Artigo gerado com sucesso: [${newPost.category}] ${newPost.title}`);
  return newPost;
}
