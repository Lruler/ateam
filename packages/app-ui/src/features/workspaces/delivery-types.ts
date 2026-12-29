import type { TaskStatus } from "@ateam/shared";
import type { Phase } from "../agents/automation/bot-model";

// GET /api/projects/:id/deliveries?limit=30&cursor=...  (limit 1..100)
// Optional ?task_id=... | ?run_id=... | ?id=... returns the complete matching
// group, even for a child task. ID is opaque. Times are epoch milliseconds.
export type ProjectDeliveries = {
  items: ProjectDelivery[];
  next_cursor: string | null;
  total: number;
};

export type ProjectDelivery = {
  id: string;
  kind: "task" | "lead" | "bot";
  title: string;
  number: number; // first task in this group (for display only)
  channel_id: string;
  channel_title: string;
  thread_root_id: string | null;
  source_message_id: string | null;
  delegation_source_id?: string | null;
  source_text: string | null;
  lead_agent_id: string | null;
  created_at: number;
  updated_at: number;
  tasks: DeliveryTask[]; // chronological, includes superseded attempts
  events: DeliveryEvent[]; // chronological
  reports: DeliveryReport[]; // chronological; version is 1-based
  receipts: DeliveryReceipt[]; // chronological
  bot: DeliveryBot | null;
  lead: { accepted: boolean; evidence: string | null; report_message_ids: string[] } | null;
};

export type DeliveryTask = {
  id: string;
  number: number;
  title: string;
  status: TaskStatus;
  agent_id: string | null;
  agent_name: string | null;
  created_at: number;
  stage: "work" | "verify" | null;
  version: number | null; // bot attempt revision, may skip numbers
  review_of: string | null; // existing task review endpoint, only for in_review
};

export type DeliveryBot = {
  id: string; // run ID
  rule: string;
  owner: string; // original agent for /automation, can differ from worker
  worker: string;
  reviewer: string;
  revision: number;
  phase: Phase;
  stage: "work" | "verify";
  paused: boolean;
  can_resolve: boolean; // viewer may use existing resolve API
  evidence: string | null; // accept only with evidence and phase=review
};

export type DeliveryEvent = {
  id: string;
  thread_root_id: string | null; // actual event location can differ from the source
  task_id: string | null;
  agent_id: string | null;
  agent_name: string | null;
  at: number;
  kind:
    | "task_create"
    | "task_claim"
    | "task_assign"
    | "task_unclaim"
    | "task_status"
    | "task_edit"
    | "delivered"
    | "failed"
    | "report"
    | "accepted"
    | "returned"
    | "stopped"
    | "continued"
    | "reassigned";
  status: TaskStatus | null;
  message_id: string | null;
};

export type DeliveryReport = {
  version: number;
  task_id: string;
  agent_id: string | null;
  agent_name: string | null;
  stage: "work" | "verify" | null;
  message_id: string;
  at: number;
  text: string;
  fingerprint: string; // SHA-256 of UTF-8 report text
  attachments: {
    id: string;
    filename: string;
    content_type: string;
    size: number;
    revision: number;
    available: boolean;
  }[];
};

export type DeliveryReceipt = {
  kind: "accepted" | "returned" | "stopped" | "continued" | "reassigned";
  task_id: string | null; // null for a bot run decision
  revision: number | null; // bot revision that was reviewed
  message_id: string | null; // old runs may have no reply
  report_message_ids: string[]; // reports covered by this decision
  user_id: string | null;
  at: number;
};
