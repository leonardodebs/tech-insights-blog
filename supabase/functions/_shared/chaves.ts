/**
 * Lê a chave pública do projeto no ambiente da Edge Function.
 *
 * SUPABASE_PUBLISHABLE_KEYS é um JSON no formato { "default": "sb_publishable_..." }.
 * A SUPABASE_ANON_KEY é a reserva enquanto a chave antiga existir.
 */
export function lerChavePublica(
  lerEnv: (nome: string) => string | undefined,
): string | undefined {
  try {
    const chaves = JSON.parse(lerEnv("SUPABASE_PUBLISHABLE_KEYS") || "{}");
    if (chaves?.default) return chaves.default;
  } catch {
    console.error("SUPABASE_PUBLISHABLE_KEYS não é um JSON válido.");
  }
  return lerEnv("SUPABASE_ANON_KEY") || undefined;
}
