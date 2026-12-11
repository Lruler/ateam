import { z } from 'zod';

export const ProjectStageSchema = z.enum([
  'planned',
  'analysis',
  'development',
  'integration',
  'verification',
  'delivered',
]);
export const ProjectLinkKindSchema = z.enum(['meego', 'pipeline', 'document', 'code', 'other']);
function resourceUrl(raw: string): string | null {
  try {
    if (/[\s\u0000-\u001f\u007f]/u.test(raw)) return null;
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.href.length <= 2048
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export const ProjectRepositorySchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  url: z
    .string()
    .max(2048)
    .refine((raw) => {
      const url = resourceUrl(raw);
      return url !== null && !new URL(url).search && !new URL(url).hash;
    })
    .nullable(),
  root_commit: z
    .string()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
    .nullable(),
});
export type ProjectRepository = z.infer<typeof ProjectRepositorySchema>;

const storedBrief = z.object({
  goal: z.string(), // Existing workspaces may supply a long, unmodified description.
  acceptance: z.string().trim().max(8000),
  stage: ProjectStageSchema.optional(),
  repositories: z.array(ProjectRepositorySchema).max(16).optional(),
  links: z
    .array(
      z.object({
        kind: ProjectLinkKindSchema,
        title: z.string().trim().max(120),
        url: z
          .string()
          .trim()
          .max(2048)
          .refine((raw) => resourceUrl(raw) !== null),
      }),
    )
    .max(24)
    .superRefine((links, ctx) => {
      const seen = new Set<string>();
      links.forEach((link, i) => {
        const url = resourceUrl(link.url);
        if (url === null) return;
        if (seen.has(url))
          ctx.addIssue({ code: 'custom', message: 'duplicate_project_link', path: [i, 'url'] });
        seen.add(url);
      });
    }),
});
export const ProjectBriefSchema = storedBrief.extend({ goal: z.string().trim().max(4000) });
export type ProjectStage = z.infer<typeof ProjectStageSchema>;
export type ProjectLinkKind = z.infer<typeof ProjectLinkKindSchema>;
export type ProjectBrief = z.infer<typeof ProjectBriefSchema>;
export type ProjectLink = ProjectBrief['links'][number];

export const ProjectSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  goal: z.string(),
  stage: ProjectStageSchema.optional(),
  updated_at: z.number().int(),
  archived_at: z.number().int().nullable(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const ProjectOverviewSchema = z.object({
  name: z.string(),
  created_at: z.number().int(),
  archived_at: z.number().int().nullable(),
  brief: storedBrief,
  revision: z.number().int().nonnegative(),
  can_edit: z.boolean(),
  history: z.array(
    z.object({
      revision: z.number().int().positive(),
      stage: ProjectStageSchema,
      changed_at: z.number().int(),
      changed_by: z.string().nullable(),
    }),
  ),
});
export type ProjectOverview = z.infer<typeof ProjectOverviewSchema>;

const projectSourceMessage = z.object({
  message_id: z.string(),
  thread_root_id: z.string().nullable(),
});

const projectWorkTask = z.object({
  id: z.string(),
  number: z.number().int(),
  title: z.string(),
});

const projectWorkAttribution = {
  task: projectWorkTask.optional(),
  source_kind: z.enum(['workspace', 'direct_pair']).optional(),
};

export const ProjectWorkSchema = z.object({
  agents: z
    .array(
      z.object({
        agent_id: z.string(),
        agent_name: z.string(),
        status: z.enum(['running', 'idle', 'unavailable', 'unknown']),
      }),
    )
    .optional(),
  runs: z.array(
    z.object({
      ...projectWorkAttribution,
      agent_id: z.string(),
      channel_id: z.string(),
      channel_title: z.string(),
      status: z.enum(['starting', 'thinking', 'tool_running', 'waiting']),
      tool: z.string().nullable(),
      subject: z.string().nullable(),
      started_at: z.number().int(),
    }),
  ),
  assignments: z.array(
    z.object({
      status: z.enum(['todo', 'in_progress', 'in_review']).optional(),
      open_count: z.number().int().positive().optional(),
      agent_id: z.string(),
      id: z.string(),
      number: z.number().int(),
      title: z.string(),
      channel_id: z.string().optional(),
      channel_title: z.string().optional(),
    }),
  ),
  task_events: z
    .array(
      z.object({
        id: z.string(),
        thread_root_id: z.string().nullable().optional(),
        task_id: z.string(),
        number: z.number().int(),
        title: z.string(),
        agent_id: z.string(),
        agent_name: z.string(),
        channel_id: z.string(),
        channel_title: z.string(),
        at: z.number().int(),
        kind: z.enum([
          'task_created',
          'task_claimed',
          'task_assigned',
          'task_handoff',
          'task_started',
          'task_in_review',
          'task_completed',
          'task_closed',
          'task_reopened',
        ]),
        turn_id: z.string().optional(),
        handoff: z
          .object({
            from_agent_id: z.string(),
            from_agent_name: z.string(),
            from_event_id: z.string().optional(),
          })
          .optional(),
        actor_kind: z.enum(['agent', 'user']).optional(),
        actor_name: z.string().optional(),
      }),
    )
    .optional(),
  changes: z.array(
    z.object({
      ...projectWorkAttribution,
      id: z.string(),
      operation_id: z.string().optional(),
      turn_id: z.string().optional(),
      attachment_id: z.string().optional(),
      source_message: projectSourceMessage.optional(),
      agent_id: z.string(),
      agent_name: z.string(),
      channel_id: z.string(),
      channel_title: z.string(),
      started_at: z.number().int(),
      at: z.number().int(),
      kind: z.enum(['edit', 'write', 'add', 'delete', 'move', 'upload']),
      path: z.string(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      patch: z.string().nullable(),
      truncated: z.boolean(),
    }),
  ),
  commits: z
    .array(
      z.object({
        ...projectWorkAttribution,
        id: z.string(),
        agent_id: z.string(),
        agent_name: z.string(),
        channel_id: z.string(),
        channel_title: z.string(),
        at: z.number().int(),
        title: z.string(),
        repository: z.string().nullable(),
        turn_id: z.string().optional(),
        source_message: projectSourceMessage.optional(),
      }),
    )
    .optional(),
  has_more_changes: z.boolean().optional(),
});
export type ProjectWork = z.infer<typeof ProjectWorkSchema>;

export const ProjectDmEvidenceSchema = ProjectWorkSchema.pick({ changes: true }).extend({
  commits: ProjectWorkSchema.shape.commits.unwrap(),
});
