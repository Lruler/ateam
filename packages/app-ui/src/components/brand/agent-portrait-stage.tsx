import ensembleUrl from "./ateam-ensemble.webp";

export function AgentPortraitStage(): JSX.Element {
  return (
    <div className="agent-portrait-stage" aria-hidden="true">
      <img src={ensembleUrl} alt="" width={1448} height={1086} draggable={false} />
    </div>
  );
}
