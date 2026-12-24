import { describe, expect, it, vi } from 'vitest';
import { lerChavePublica } from '../../supabase/functions/_shared/chaves';

const ler = (env: Record<string, string>) => lerChavePublica((nome) => env[nome]);

describe('lerChavePublica', () => {
  it('prefere a chave nova', () => {
    expect(ler({ SUPABASE_PUBLISHABLE_KEYS: '{"default":"nova"}', SUPABASE_ANON_KEY: 'antiga' })).toBe('nova');
  });

  it('usa a antiga se a nova não existir', () => {
    expect(ler({ SUPABASE_ANON_KEY: 'antiga' })).toBe('antiga');
    expect(ler({ SUPABASE_PUBLISHABLE_KEYS: '{}', SUPABASE_ANON_KEY: 'antiga' })).toBe('antiga');
  });

  it('usa a antiga se o JSON estiver quebrado', () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(ler({ SUPABASE_PUBLISHABLE_KEYS: 'x', SUPABASE_ANON_KEY: 'antiga' })).toBe('antiga');
    erro.mockRestore();
  });

  it('devolve undefined sem nenhuma chave', () => {
    expect(ler({})).toBeUndefined();
  });
});
