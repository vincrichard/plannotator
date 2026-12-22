export interface ArchivedPlan {
  filename: string;
  title: string;
  date: string;
  // ISO string from file mtime
  timestamp: string;
  status: "approved" | "denied" | "unknown";
  size: number;
}
