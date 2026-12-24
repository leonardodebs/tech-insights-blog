/**
 * Recuperação de senha do painel.
 *
 * O link do e-mail volta para a raiz do site com o resultado no hash
 * (#access_token=... ou #error=...). O HashRouter leria isso como rota
 * desconhecida e mostraria uma tela vazia, então o hash precisa ser tratado
 * antes de o roteador montar.
 */
const CHAVE = 'recuperacao-senha';

export type RetornoDeAuth = 'recuperacao' | 'erro' | null;

/** Classifica o hash da URL. Rotas normais (#/admin) devolvem null. */
export function lerRetornoDeAuth(hash: string): RetornoDeAuth {
  if (!hash.startsWith('#') || hash.startsWith('#/')) return null;
  const params = new URLSearchParams(hash.slice(1));
  if (params.has('access_token') && params.get('type') === 'recovery') return 'recuperacao';
  if (params.has('error_code') || params.has('error')) return 'erro';
  return null;
}

// sessionStorage: vale só para esta aba e sobrevive a um refresh no meio do fluxo.
export const marcarRecuperacao = (valor: 'pendente' | 'erro') => sessionStorage.setItem(CHAVE, valor);
export const lerRecuperacao = () => sessionStorage.getItem(CHAVE);
export const limparRecuperacao = () => sessionStorage.removeItem(CHAVE);

/**
 * Troca o token do hash por uma sessão e leva ao painel. Precisa terminar antes
 * da renderização: o Analytics carrega com ela e enviaria a URL com o token.
 */
export async function tratarRetornoDeAuth(): Promise<void> {
  const retorno = lerRetornoDeAuth(window.location.hash);
  if (!retorno) return;

  let ok = false;
  try {
    if (retorno === 'recuperacao') {
      // Criar o cliente já processa o hash; getSession espera isso terminar.
      const { supabase } = await import('./supabase');
      const { data } = await supabase.auth.getSession();
      ok = data.session !== null;
    }
  } finally {
    marcarRecuperacao(ok ? 'pendente' : 'erro');
    window.history.replaceState(null, '', `${import.meta.env.BASE_URL}#/admin`);
  }
}
