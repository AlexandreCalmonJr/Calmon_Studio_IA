import React from 'react';
import styles from './AppShell.module.css';

export interface AppShellProps {
  /** Navegação primária (rail esquerdo). */
  rail: React.ReactNode;
  /** Barra superior global; omitida em telas fullscreen. */
  topbar?: React.ReactNode;
  /** Slot do dock inferior flutuante. */
  dock?: React.ReactNode;
  /** Painel contextual sob demanda (não fixo). */
  contextPanel?: React.ReactNode;
  /** Nome acessível do painel contextual. */
  contextLabel?: string;
  /** Camadas fora do palco: launchpad, modais, toasts. */
  overlays?: React.ReactNode;
  /** Conteúdo principal. */
  children: React.ReactNode;
  /** Gaveta móvel do rail aberta: exibe backdrop clicável. */
  railOpen?: boolean;
  onRailClose?: () => void;
  /** Padding do main: página padrão, compacto (IDE) ou nenhum (fullscreen). */
  mainInset?: 'page' | 'compact' | 'none';
  mainScroll?: 'auto' | 'hidden';
  mainId?: string;
  skipLinkLabel?: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Shell do app: rail de navegação + topbar + área principal (com painel
 * contextual opcional) + slot de dock. Layout em CSS Modules sobre tokens.
 */
export const AppShell: React.FC<AppShellProps> = ({
  rail,
  topbar,
  dock,
  contextPanel,
  contextLabel = 'Contexto',
  overlays,
  children,
  railOpen = false,
  onRailClose,
  mainInset = 'page',
  mainScroll = 'auto',
  mainId = 'main-content',
  skipLinkLabel = 'Pular para o conteúdo',
  className = '',
  style,
}) => (
  <div className={[styles.shell, className].filter(Boolean).join(' ')} style={style}>
    <a className={styles.skipLink} href={`#${mainId}`}>
      {skipLinkLabel}
    </a>

    {railOpen && (
      <button
        type="button"
        className={styles.backdrop}
        aria-label="Fechar menu de navegação"
        onClick={onRailClose}
      />
    )}

    {rail}

    <div className={styles.stage}>
      {topbar}
      <div className={styles.workspace}>
        <main
          id={mainId}
          className={styles.main}
          data-inset={mainInset}
          data-scroll={mainScroll}
          tabIndex={-1}
        >
          {children}
        </main>
        {contextPanel && (
          <aside className={styles.context} aria-label={contextLabel}>
            {contextPanel}
          </aside>
        )}
      </div>
      {dock}
    </div>

    {overlays}
  </div>
);
