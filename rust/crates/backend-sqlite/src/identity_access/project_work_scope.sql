WITH channels AS (
    SELECT c.id, c.title, cu.user_id IS NOT NULL AS joined
    FROM conversations c
    LEFT JOIN conversation_users cu ON cu.conversation_id=c.id AND cu.user_id=?1
    WHERE c.workspace_id=?2 AND c.placement_kind='workspace'
      AND (cu.user_id IS NOT NULL OR
           (c.visibility='public' AND c.roster_policy='open' AND c.archived_at IS NULL))
), participants AS (
    SELECT c.id AS channel_id, c.title AS channel_title, c.joined, ca.agent_id
    FROM channels c JOIN conversation_agents ca ON ca.conversation_id=c.id
), project_tasks AS (
    SELECT t.id,t.task_number,t.title FROM tasks t JOIN channels c ON c.id=t.conversation_id AND c.joined
    WHERE t.workspace_id=?2
), visible_dm_pairs AS (
    SELECT id AS channel_id, '' AS channel_title, endpoint_b_id AS agent_id
    FROM conversations WHERE placement_kind='direct_pair' AND endpoint_a_kind='human'
      AND endpoint_a_id=?1 AND endpoint_b_kind='agent'
    UNION ALL
    SELECT id, '', endpoint_a_id
    FROM conversations WHERE placement_kind='direct_pair' AND endpoint_b_kind='human'
      AND endpoint_b_id=?1 AND endpoint_a_kind='agent'
), linked_dm_pairs AS (
    SELECT src.conversation_id AS channel_id FROM project_tasks t
    JOIN task_message_requests r ON r.task_id=t.id
    JOIN messages src ON src.id=r.message_id AND src.from_user_id=?1
    UNION
    SELECT l.conversation_id FROM project_tasks t JOIN task_dm_evidence_links l ON l.task_id=t.id
)
