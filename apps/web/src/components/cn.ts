import clsx, { type ClassValue } from "clsx";

/** Joins class names (thin wrapper over clsx so components share one helper). */
export function cn(...values: ClassValue[]): string {
  return clsx(values);
}
