export const PROFILE_FILE_EDIT_LIMIT = 64 * 1024;

export function isAgentSkillName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 64 &&
    /^[\p{L}\p{N}]/u.test(value) &&
    !/[^\p{L}\p{M}\p{N}_-]/u.test(value)
  );
}

export function agentSkillNameFromPath(path: string): string | null {
  const segments = path.split('/');
  const name = segments[1];
  return segments.length === 3 &&
    segments[0] === 'skills' &&
    segments[2] === 'SKILL.md' &&
    name &&
    isAgentSkillName(name)
    ? name
    : null;
}
