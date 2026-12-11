/** Append-only development workspace facts. Host paths remain on their owning host. */
export const DEVELOPMENT_V103_SQL = `
CREATE TABLE development_requirements (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id),
 workspace_id TEXT NOT NULL REFERENCES workspaces(id), conversation_id TEXT NOT NULL UNIQUE REFERENCES conversations(id),
 revision INTEGER NOT NULL CHECK(revision>0), context_revision INTEGER NOT NULL CHECK(context_revision>0),
 archived_at INTEGER, data_json TEXT NOT NULL CHECK(json_valid(data_json))
);
CREATE INDEX development_requirements_owner ON development_requirements(owner_user_id);
CREATE TABLE development_role_revisions (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id), template_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0), data_json TEXT NOT NULL CHECK(json_valid(data_json)),
 UNIQUE(template_id,version)
);
CREATE TRIGGER development_roles_immutable BEFORE UPDATE ON development_role_revisions
 BEGIN SELECT RAISE(ABORT,'role revisions are immutable'); END;
CREATE TABLE development_repository_bindings (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL REFERENCES users(id), host_id TEXT NOT NULL REFERENCES hosts(id),
 repository_id TEXT NOT NULL, data_json TEXT NOT NULL CHECK(json_valid(data_json)), UNIQUE(host_id,repository_id)
);
CREATE TABLE development_participants (
 id TEXT PRIMARY KEY, requirement_id TEXT NOT NULL REFERENCES development_requirements(id),
 agent_id TEXT NOT NULL UNIQUE REFERENCES agents(id), host_id TEXT NOT NULL REFERENCES hosts(id),
 template_revision_id TEXT NOT NULL REFERENCES development_role_revisions(id),
 status TEXT NOT NULL CHECK(status IN ('pending','preparing','ready','failed','paused')),
 execution_revision INTEGER NOT NULL CHECK(execution_revision>0), context_revision INTEGER NOT NULL CHECK(context_revision>0),
 data_json TEXT NOT NULL CHECK(json_valid(data_json))
);
CREATE TABLE development_resources (
 id TEXT PRIMARY KEY, requirement_id TEXT NOT NULL REFERENCES development_requirements(id),
 data_json TEXT NOT NULL CHECK(json_valid(data_json))
);
CREATE TABLE development_evidence (
 id TEXT PRIMARY KEY, requirement_id TEXT NOT NULL REFERENCES development_requirements(id),
 data_json TEXT NOT NULL CHECK(json_valid(data_json))
);
CREATE TRIGGER development_evidence_immutable BEFORE UPDATE ON development_evidence
 BEGIN SELECT RAISE(ABORT,'development evidence is immutable'); END;
CREATE INDEX development_participants_requirement ON development_participants(requirement_id);
CREATE INDEX development_resources_requirement ON development_resources(requirement_id);
CREATE INDEX development_evidence_requirement ON development_evidence(requirement_id);
`;
