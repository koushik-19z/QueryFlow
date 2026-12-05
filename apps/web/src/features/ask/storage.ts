// Ask QueryFlow UI preferences. Only ids and flags are stored - never prompts, SQL or results.
const CONVERSATIONS_KEY = "qf.ask.conversations";
const LEARNING_KEY = "qf.ask.learningMode";

function readMap(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(CONVERSATIONS_KEY) ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, string>;
  } catch {
    // ignore corrupt or unavailable storage
  }
  return {};
}

function scope(workspaceId: string, connectionId: string): string {
  return `${workspaceId}:${connectionId}`;
}

export function loadConversationId(workspaceId: string, connectionId: string): string | null {
  const value = readMap()[scope(workspaceId, connectionId)];
  return typeof value === "string" && value ? value : null;
}

export function storeConversationId(workspaceId: string, connectionId: string, conversationId: string | null): void {
  try {
    const map = readMap();
    if (conversationId) map[scope(workspaceId, connectionId)] = conversationId;
    else delete map[scope(workspaceId, connectionId)];
    window.localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(map));
  } catch {
    // preference only
  }
}

export function loadLearningMode(): boolean {
  try {
    return window.localStorage.getItem(LEARNING_KEY) === "1";
  } catch {
    return false;
  }
}

export function storeLearningMode(on: boolean): void {
  try {
    window.localStorage.setItem(LEARNING_KEY, on ? "1" : "0");
  } catch {
    // preference only
  }
}

export interface ExamplePrompt {
  label: string;
  prompt: string;
  kind: "read" | "clarify" | "change" | "bangla";
  /** Needs the "allow change requests" mode (editor or above). */
  needsWrite?: boolean;
}

/** Plan 12.2 demo prompts plus one Bangla prompt (F-022). */
export const EXAMPLE_PROMPTS: ExamplePrompt[] = [
  { kind: "read", label: "Top 10 CGPA in CSE", prompt: "Show the 10 students with the highest CGPA in CSE." },
  { kind: "read", label: "Enrollments by course", prompt: "Count enrollments by course and sort from highest to lowest." },
  { kind: "read", label: "Students with no enrollment", prompt: "Find students who have not enrolled in any course." },
  { kind: "clarify", label: "Show top students (ambiguous)", prompt: "Show top students." },
  { kind: "bangla", label: "বাংলা: সিএসই বিভাগের সেরা ৫ জন", prompt: "সিএসই বিভাগের সর্বোচ্চ সিজিপিএ পাওয়া ৫ জন শিক্ষার্থীর নাম ও সিজিপিএ দেখাও।" },
  { kind: "change", label: "Change a student's email", prompt: "Change the email of student 3 to samira.akter@example.test", needsWrite: true },
];
