import type { ReactNode } from "react";
import {
  Blocks,
  Cable,
  CheckSquare,
  FileUp,
  History as HistoryIcon,
  House,
  ImageUp,
  MessageSquareText,
  Network,
  Settings as SettingsIcon,
  Table2,
  TerminalSquare,
} from "lucide-react";

export interface NavPage {
  to: string;
  label: string;
  /** One plain-language line, shown in the search palette. */
  description: string;
  icon: ReactNode;
  end?: boolean;
  /** Extra words the search palette matches ("sql", "csv"...). */
  keywords?: string;
  /** Shows the pending-review counter. */
  counter?: "pending";
}

export interface NavGroup {
  title: string;
  items: NavPage[];
}

/** Every destination of the sidebar, in order. The search palette uses the same list. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Main menu",
    items: [
      { to: "/", label: "Home", description: "Your activity, recent queries and shortcuts.", icon: <House />, end: true, keywords: "dashboard overview start" },
      { to: "/ask", label: "Ask QueryFlow", description: "Ask a question in plain English or Bangla and get a query you can check.", icon: <MessageSquareText />, keywords: "question ask english bangla chat" },
      { to: "/image-to-sql", label: "Diagram to tables", description: "Upload a picture of a table design and turn it into real tables.", icon: <ImageUp />, keywords: "image picture diagram erd screenshot upload schema" },
      { to: "/studio", label: "SQL Studio", description: "Write and run SQL with autocomplete and safety checks.", icon: <TerminalSquare />, keywords: "sql editor query run write" },
    ],
  },
  {
    title: "Data",
    items: [
      { to: "/data", label: "Tables", description: "Browse, filter and export rows. Request changes for review.", icon: <Table2 />, keywords: "data browse rows records" },
      { to: "/builder", label: "Query Builder", description: "Build a query by picking tables, columns and filters.", icon: <Blocks />, keywords: "visual builder join filter" },
      { to: "/import", label: "Import a file", description: "Load a CSV or Excel file into a new table.", icon: <FileUp />, keywords: "csv excel xlsx upload import" },
      { to: "/erd", label: "Schema diagram", description: "See how the tables connect to each other.", icon: <Network />, keywords: "erd relationships keys diagram schema" },
    ],
  },
  {
    title: "Review",
    items: [
      { to: "/history", label: "History", description: "Every query you ran, with its result status.", icon: <HistoryIcon />, keywords: "history runs log audit activity" },
      { to: "/approvals", label: "Approvals", description: "Changes waiting for a reviewer's decision.", icon: <CheckSquare />, counter: "pending", keywords: "approve review pending changes requests" },
    ],
  },
  {
    title: "Account",
    items: [
      { to: "/connections", label: "Databases", description: "The databases this workspace can use.", icon: <Cable />, keywords: "database connection postgres" },
      { to: "/settings", label: "Settings", description: "Workspace members, limits and preferences.", icon: <SettingsIcon />, keywords: "settings members preferences team" },
    ],
  },
];

export const NAV_PAGES: NavPage[] = NAV_GROUPS.flatMap((group) => group.items);
