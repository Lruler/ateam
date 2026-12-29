-- Materialize only identifiers before grouping. A public preview, a DM link
-- and a task in a different project must not affect counts or pagination.
WITH visible AS MATERIALIZED (
    SELECT t.id AS task, t.task_number,
           CASE WHEN coalesce(b.id,archived.id) IS NOT NULL THEN 'bot:' || coalesce(b.id,archived.id)
                WHEN d.task_id IS NOT NULL AND src.from_kind='user' AND src.thread_root_id IS NULL
                  AND NULLIF(json_extract(CASE WHEN json_valid(src.metadata) THEN src.metadata END,
                                          '$.lead_agent_id'), '') IS NOT NULL
                  THEN 'lead:' || src.id
                WHEN d.step_id IS NOT NULL AND src.id IS NOT NULL THEN 'workflow:' || src.id
                ELSE 'task:' || t.id END AS delivery,
           coalesce(b.id,archived.id) AS run, src.id AS source,
           coalesce(a.stage,json_extract(origin.metadata,'$.commission.stage')) AS stage,
           coalesce(a.version,json_extract(origin.metadata,'$.commission.version')) AS version
    FROM tasks t
    JOIN conversations c ON c.id=t.conversation_id AND c.placement_kind='workspace'
                        AND c.workspace_id=?2
    JOIN conversation_users cu ON cu.conversation_id=c.id AND cu.user_id=?1
    LEFT JOIN message_task_delegations d ON d.task_id=t.id
    LEFT JOIN bot_attempts a ON a.task_id=t.id
    LEFT JOIN bot_runs b ON b.id=a.run_id AND b.id=t.thread_root_id
          AND EXISTS (SELECT 1 FROM delivery_rules r WHERE r.id=b.rule_id AND r.conversation_id=c.id)
    -- Only the server's explicit commission on the exact dispatch source
    -- can recover membership after a rule cascade. Sharing a thread cannot.
    LEFT JOIN messages origin ON b.id IS NULL AND origin.id=d.source_message_id
        AND origin.conversation_id=c.id AND origin.from_kind='system' AND origin.cc_source_message_id IS NULL
        AND json_extract(CASE WHEN json_valid(origin.metadata) THEN origin.metadata END,'$.subtype')='schedule_fire'
        AND json_extract(origin.metadata,'$.commission.workspace')=?2
        AND json_extract(origin.metadata,'$.commission.run')=t.thread_root_id
    LEFT JOIN messages archived ON origin.id IS NOT NULL AND archived.id=t.thread_root_id
        AND archived.conversation_id=c.id AND archived.thread_root_id IS NULL AND archived.from_kind='system'
    LEFT JOIN messages src ON src.id=coalesce(b.id,archived.id,d.source_message_id,t.source_message_id,
                                t.created_event_message_id)
        AND src.conversation_id=c.id AND src.cc_source_message_id IS NULL
    WHERE t.workspace_id=?2 AND t.board_key='ws:' || ?2
), grouped AS (
    -- Task numbers are immutable and unique on this single workspace board.
    -- New attempts and status changes cannot reorder previously paged items.
    SELECT delivery, min(task_number) AS first_number
    FROM visible
    GROUP BY delivery
    HAVING (?3 IS NULL OR max(task=?3)) AND (?4 IS NULL OR max(run=?4))
       AND (?5 IS NULL OR delivery=?5)
), page AS (
    SELECT * FROM grouped
    WHERE ?6 IS NULL OR first_number < ?6
    ORDER BY first_number DESC LIMIT ?7
)
SELECT totals.total, p.delivery, p.first_number, v.run,
       t.id, t.task_number, t.title, t.status, t.created_at, t.last_edited_at, t.closed_at,
       t.assignee_agent_id, coalesce(nullif(agent.display_name,''), agent.name) AS agent_name,
       c.id AS channel_id, c.title AS channel_title,
       c.closed_at IS NULL AND c.archived_at IS NULL AND w.archived_at IS NULL AS writable,
       root.id AS thread_root_id, src.id AS source_message_id, src.from_user_id AS source_user_id,
       CASE WHEN p.delivery LIKE 'workflow:%' AND src.from_kind='system' AND json_valid(src.metadata)
              THEN coalesce(json_extract(src.metadata,'$.title'),src.content)
            WHEN v.run IS NOT NULL AND json_valid(src.metadata)
              THEN coalesce(json_extract(src.metadata,'$.body'),src.content)
            ELSE src.content END AS source_text,
       CASE WHEN p.delivery LIKE 'lead:%'
            THEN json_extract(src.metadata,'$.lead_agent_id') END AS lead_agent_id,
       v.version, v.stage, b.updated_at AS run_updated_at, r.user_id AS run_user,
       CASE WHEN d.task_id IS NOT NULL AND v.run IS NULL AND (src.from_kind IN ('user','agent') OR d.step_id IS NOT NULL)
            THEN src.id END AS delegation_source_id,
       d.event_message_id, coalesce(d.dispatch_agent_id,d.initial_agent_id) AS initial_agent_id, d.report_message_id,
       i.delivered_at, i.failed_at
FROM (SELECT count(*) AS total FROM grouped) totals
LEFT JOIN page p ON true
LEFT JOIN visible v ON v.delivery=p.delivery
LEFT JOIN tasks t ON t.id=v.task
LEFT JOIN conversations c ON c.id=t.conversation_id
LEFT JOIN workspaces w ON w.id=c.workspace_id
LEFT JOIN messages src ON src.id=v.source
LEFT JOIN messages root ON root.id=coalesce(t.thread_root_id, src.thread_root_id, t.source_message_id)
    AND root.conversation_id=c.id AND root.thread_root_id IS NULL AND root.cc_source_message_id IS NULL
LEFT JOIN agents agent ON agent.id=t.assignee_agent_id
LEFT JOIN bot_runs b ON b.id=v.run
LEFT JOIN delivery_rules r ON r.id=b.rule_id
LEFT JOIN message_task_delegations d ON d.task_id=t.id
LEFT JOIN conversation_inboxes i ON i.message_id=d.event_message_id
    AND i.agent_id=coalesce(d.dispatch_agent_id,d.initial_agent_id) AND i.conversation_id=c.id AND i.delivery_kind='turn'
ORDER BY p.first_number DESC,t.task_number
