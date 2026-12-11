import { portraitImage } from "@/lib/agent-portraits";

export function AgentPortraitStage(): JSX.Element {
  return (
    <div className="agent-portrait-stage" aria-hidden="true">
      <div className="agent-portrait-card">
        <img src={portraitImage("claude")} alt="" width={512} height={512} />
        <span>Claude Code</span>
      </div>
      <div className="agent-portrait-card">
        <img src={portraitImage("gpt")} alt="" width={512} height={512} />
        <span>Codex</span>
      </div>
    </div>
  );
}
