interface OrbAvatarProps {
  size?: 'xs' | 'sm' | 'lg';
  className?: string;
}

export function OrbAvatar({ size = 'sm', className = '' }: OrbAvatarProps) {
  const sizeClass =
    size === 'xs'
      ? 'w-5 h-5 calmon-orb-sm'
      : size === 'sm'
        ? 'w-6 h-6 calmon-orb-sm'
        : 'w-[72px] h-[72px]';

  return <div className={`calmon-orb shrink-0 ${sizeClass} ${className}`} aria-hidden="true" />;
}
