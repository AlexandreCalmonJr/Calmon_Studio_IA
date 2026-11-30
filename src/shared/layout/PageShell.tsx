import React from 'react';
import { PageHeader, type PageHeaderProps } from './PageHeader';

interface PageShellProps {
  title: string;
  subtitle?: string;
  meta?: PageHeaderProps['meta'];
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  variant?: PageHeaderProps['variant'];
  fluid?: boolean;
  maxWidth?: 'narrow' | 'catalog' | 'wide';
  className?: string;
  headerClassName?: string;
  children: React.ReactNode;
}

const MAX_WIDTH_MAP: Record<NonNullable<PageShellProps['maxWidth']>, string> = {
  narrow: 'var(--content-max-narrow)',
  catalog: 'var(--content-max-catalog)',
  wide: 'var(--content-max-wide)',
};

export const PageShell: React.FC<PageShellProps> = ({
  title,
  subtitle,
  meta,
  icon,
  actions,
  variant = 'flat',
  fluid = false,
  maxWidth = 'wide',
  className = '',
  headerClassName = '',
  children,
}) => {
  const shellClass = fluid ? 'jarvis-page-shell--fluid' : 'jarvis-page-shell';
  const style = !fluid ? { maxWidth: MAX_WIDTH_MAP[maxWidth] } : undefined;

  return (
    <div className={`${shellClass}${className ? ` ${className}` : ''}`} style={style}>
      <PageHeader
        title={title}
        subtitle={subtitle}
        meta={meta}
        icon={icon}
        actions={actions}
        variant={variant}
        className={headerClassName}
      />
      <div className="calmon-page-shell__body">{children}</div>
    </div>
  );
};
