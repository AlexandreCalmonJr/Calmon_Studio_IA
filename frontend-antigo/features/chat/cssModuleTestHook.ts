import { registerHooks } from 'node:module';

let registered = false;

/**
 * Testes SSR rodam no Node, que não carrega CSS. Este hook troca imports de
 * `.module.css` por um Proxy de nomes estáveis, preservando o contrato dos
 * componentes que usam CSS Modules sem exigir um bundler no teste.
 *
 * Deve ser chamado antes do import dinâmico do componente:
 * `registerCssModuleHook(); const { X } = await import('./X');`
 */
export const registerCssModuleHook = (): void => {
  if (registered) return;
  registered = true;
  registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.css')) {
        return {
          format: 'module',
          source:
            "const styles = new Proxy({}, { get: (_target, key) => String(key) }); export default styles;",
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
};
