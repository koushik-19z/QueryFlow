// Barrel for the design system and shared domain components (ARCHITECTURE 8.3).
// Feature code imports from "@/components" and does not re-implement these.
export { cn } from "./cn";

// Primitives
export { Button, IconButton, type ButtonProps, type ButtonVariant, type ButtonSize, type IconButtonProps } from "./Button";
export { Input, Textarea, Select, Checkbox, Label, Field, type InputProps, type TextareaProps, type SelectProps, type CheckboxProps, type FieldProps } from "./Form";
export { Card, PageHeader, Page, type CardProps, type PageHeaderProps } from "./Card";
export { Badge, RiskBadge, StatusBadge, type BadgeProps, type BadgeTone } from "./Badge";
export { Tabs, TabPanel, type TabsProps, type TabItem } from "./Tabs";
export { Modal, Drawer, type ModalProps, type DrawerProps } from "./Modal";
export { ToastProvider, useToast, type ToastApi } from "./Toast";
export {
  Spinner,
  LoadingBlock,
  Skeleton,
  SkeletonRows,
  EmptyState,
  ErrorState,
  ErrorBanner,
  describeError,
  type SpinnerProps,
  type EmptyStateProps,
  type ErrorStateProps,
  type ErrorBannerProps,
  type ErrorInfo,
} from "./Feedback";
export { CodeBlock, type CodeBlockProps } from "./CodeBlock";
export { Tooltip, type TooltipProps } from "./Tooltip";
export { Dropdown, type DropdownProps, type DropdownItem } from "./Dropdown";
export { Table, THead, TBody, TR, TH, TD, Pagination, type TRProps, type PaginationProps } from "./Table";

// Domain
export { PolicyBadge, PolicyChecks, ValidationPanel, type PolicyChecksProps, type ValidationPanelProps } from "./PolicyChecks";
export { RoleGate, type RoleGateProps } from "./RoleGate";
export { SchemaTree, type SchemaTreeProps } from "./SchemaTree";
export { SqlEditor, type SqlEditorProps, type SqlEditorHandle, type SqlEditorMarker } from "./SqlEditor";
export { ResultGrid, type ResultGridProps } from "./ResultGrid";
export { ApprovalModal, type ApprovalModalProps } from "./ApprovalModal";
