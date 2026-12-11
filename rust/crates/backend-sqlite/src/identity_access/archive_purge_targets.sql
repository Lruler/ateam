WITH owned AS (
  SELECT w.id, w.name, w.owner_agent_id, w.archived_at FROM workspaces w
  JOIN workspace_users u ON u.workspace_id=w.id AND u.user_id=?1 AND u.role='owner'
), targets(kind, id, workspace_id, title, archived_at) AS (
  SELECT 'workspace', id, id, name, archived_at FROM owned
  WHERE owner_agent_id IS NULL AND archived_at IS NOT NULL
  UNION ALL
  SELECT 'channel', c.id, c.workspace_id, c.title, c.archived_at FROM conversations c
  JOIN owned w ON w.id=c.workspace_id JOIN conversation_users u ON u.conversation_id=c.id
  WHERE u.user_id=?1 AND c.placement_kind='workspace' AND c.archived_at IS NOT NULL
)
