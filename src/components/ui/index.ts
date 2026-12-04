export { Button, IconButton } from './Button';
export type { ButtonProps, ButtonSize, ButtonVariant, IconButtonProps } from './Button';

export { Input, Textarea, Select } from './Input';
export type { InputProps, TextareaProps, SelectProps, SelectOption } from './Input';

export { Card, CardHeader, CardBody, CardFooter, Panel } from './Card';
export type { CardProps, CardHeaderProps } from './Card';

export { Badge, StatusIndicator } from './Badge';
export type { BadgeProps, BadgeTone, StatusIndicatorProps } from './Badge';

export { Tabs } from './Tabs';
export type { TabsProps, TabItem } from './Tabs';

export { Skeleton, SkeletonCard } from './Skeleton';
export type { SkeletonProps } from './Skeleton';

export { Drawer } from './Drawer';
export type { DrawerProps } from './Drawer';

export { Checkbox, Radio, Switch } from './ToggleControls';
export type { CheckboxProps, RadioProps, SwitchProps } from './ToggleControls';

export { Avatar, Divider } from './DisplayPrimitives';
export type { AvatarProps, DividerProps } from './DisplayPrimitives';

export { Tooltip, Dropdown } from './OverlayPrimitives';
export type { TooltipProps, DropdownProps, DropdownItem } from './OverlayPrimitives';

export { Breadcrumb } from './Breadcrumb';
export type { BreadcrumbProps, BreadcrumbItem } from './Breadcrumb';

// Re-exports transitórios para evitar duplicação com diálogos já consolidados
export { Modal } from '../../shared/common/Modal';
export { ConfirmDialog } from '../../shared/common/ConfirmDialog';
