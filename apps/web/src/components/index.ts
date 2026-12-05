// Barrel for the design system and shared domain components (ARCHITECTURE 8.3).
// Feature code imports from "@/components" and does not re-implement these.
export { cn } from "./cn";

// Primitives
export {
  Button,
  IconButton,
  type ButtonProps,
  type ButtonVariant,
  type ButtonSize,
  type IconButtonProps,
  type IconButtonVariant,
} from "./Button";
export { Input, Textarea, Select, Checkbox, Label, Field, type InputProps, type TextareaProps, type SelectProps, type CheckboxProps, type FieldProps } from "./Form";
export { Card, SectionCard, PageHeader, Page, type CardProps, type SectionCardProps, type PageHeaderProps } from "./Card";
export { Badge, RiskBadge, StatusBadge, StatusPill, statusTone, statusLabel, type BadgeProps, type BadgeTone, type StatusPillProps } from "./Badge";
export { Tabs, TabPanel, SegmentedControl, type TabsProps, type TabItem, type SegmentedControlProps, type SegmentedOption } from "./Tabs";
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
  SupportDetails,
  supportLines,
  plainLanguage,
  productVoice,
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

// Dashboard building blocks
export {
  StatCard,
  Sparkline,
  MiniBarChart,
  TrendChip,
  percentChange,
  type StatCardProps,
  type SparklineProps,
  type MiniBarChartProps,
  type MiniBarDatum,
  type TrendChipProps,
} from "./DataViz";
export { Avatar, KeyHint, initialsOf, isMacLike, type AvatarProps, type KeyHintProps } from "./Avatar";
export { useChartColors, type ChartColors } from "./chartTheme";

// Domain
export { PolicyBadge, PolicyChecks, ValidationPanel, type PolicyChecksProps, type ValidationPanelProps } from "./PolicyChecks";
export { RoleGate, type RoleGateProps } from "./RoleGate";
export { SchemaTree, type SchemaTreeProps } from "./SchemaTree";
export { SqlEditor, type SqlEditorProps, type SqlEditorHandle, type SqlEditorMarker } from "./SqlEditor";
export { ResultGrid, type ResultGridProps } from "./ResultGrid";
export { ApprovalModal, type ApprovalModalProps } from "./ApprovalModal";
