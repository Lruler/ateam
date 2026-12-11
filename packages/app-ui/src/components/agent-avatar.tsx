import type { RuntimeKind } from "@silverhand/shared";
import {
  AntigravityIcon,
  ClaudeIcon,
  CodexIcon,
  CursorIcon,
  GeminiIcon,
  GrokIcon,
  OPENCODE_LOGO_DATA_URI,
  PiIcon,
  QODER_LOGO_DATA_URI,
} from "@/icons/agents";
import { defaultPortraitId, portraitImage } from "@/lib/agent-portraits";
import { cn } from "@/lib/cn";
import { AVATAR_PX_DEFAULT } from "./avatar-scale";

interface AgentAvatarProps {
  runtime: RuntimeKind;
  /** Pixel size of the square. Sizes come from the `AVATAR_PX` scale
   *  (#task:1440); defaults to `md` (28). */
  size?: number;
  className?: string;
  title?: string;
  /**
   * When provided, render the saved image. Otherwise show the runtime's
   * bundled portrait. The caller provides the resolved URL, either a custom
   * image's object URL or the packaged replacement for an older portrait.
   * This component never fetches or revokes it.
   *
   * Wiring rationale: avoiding internal fetches here is a firm PR-2
   * constraint. The same agent rendered in 100 message rows would
   * otherwise trigger 100 fetches and 100 object URL allocations;
   * the parent uses `useAgentAvatarObjectUrl` (single) or
   * `useAgentAvatarObjectUrls` (batch) and threads the resolved URL
   * down as a prop.
   */
  avatarObjectUrl?: string | null;
  /** Alt text rendered when an avatar image is shown. Falls back to
   *  the agent display_name or runtime name. */
  alt?: string;
}

// Monochrome vector marks, tinted via `currentColor` on a soft badge.
// Runtimes with a full-bleed raster brand logo (see `BRAND_LOGOS`) are
// NOT here — they render edge-to-edge and skip the tinted badge.
const ICONS: Partial<Record<RuntimeKind, (p: { style?: React.CSSProperties }) => JSX.Element>> = {
  claude: ClaudeIcon,
  codex: CodexIcon,
  cursor: CursorIcon,
  gemini: GeminiIcon,
  pi: PiIcon,
  grok: GrokIcon,
  // Plain initial until a maintained TRAE brand asset is available.
  trae: ({ style }) => (
    <svg viewBox="0 0 24 24" style={style} aria-hidden>
      <path d="M5 5h14v3h-5.5v12h-3V8H5z" fill="currentColor" />
    </svg>
  ),
  antigravity: AntigravityIcon,
};

// Full-color brand logos that carry their own background + corner
// radius — rendered edge-to-edge (like an uploaded avatar), no badge tint.
const BRAND_LOGOS: Partial<Record<RuntimeKind, string>> = {
  opencode: OPENCODE_LOGO_DATA_URI,
  qoder: QODER_LOGO_DATA_URI,
};

const TINTS: Partial<Record<RuntimeKind, { bg: string; fg: string }>> = {
  trae: { bg: "bg-[#09090b]", fg: "text-white" },
  grok: { bg: "bg-[#09090b]", fg: "text-white" },
  antigravity: { bg: "bg-[#ffffff]", fg: "text-[#3186ff]" },
  pi: { bg: "bg-[#09090b]", fg: "text-white" },
  claude: { bg: "bg-[#fdf3ec]", fg: "text-[#d97757]" },
  codex: { bg: "bg-[#1f1f1f]", fg: "text-white" },
  cursor: { bg: "bg-[#0f0f0f]", fg: "text-white" },
  gemini: { bg: "bg-[#e8f0fe]", fg: "text-[#1a73e8]" },
};

export function AgentAvatar({
  runtime,
  size = AVATAR_PX_DEFAULT,
  className,
  title,
  avatarObjectUrl,
  alt,
}: AgentAvatarProps): JSX.Element {
  return (
    <span
      data-avatar-ground
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-(--avatar-radius) align-middle",
        className,
      )}
      style={{ width: size, height: size }}
      title={title}
    >
      <img
        src={agentAvatarImage(runtime, avatarObjectUrl)}
        alt={alt ?? title ?? `${runtime} avatar`}
        className="h-full w-full object-cover"
        draggable={false}
      />
    </span>
  );
}

/** CLI brand mark for controls that configure a runtime, such as computer proxies. */
export function RuntimeMark({
  runtime,
  size = AVATAR_PX_DEFAULT,
}: Pick<AgentAvatarProps, "runtime" | "size">): JSX.Element {

  // Full-bleed brand logo (own background + corners) — render edge-to-edge
  // like an uploaded avatar, no tinted badge.
  const brandLogo = BRAND_LOGOS[runtime];
  if (brandLogo) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-(--avatar-radius) align-middle"
        style={{ width: size, height: size }}
        aria-hidden
      >
        <img src={brandLogo} alt="" className="h-full w-full object-cover" draggable={false} />
      </span>
    );
  }

  const Icon = ICONS[runtime];
  const tint = TINTS[runtime];
  const inner = runtime === "pi" ? size : Math.round(size * 0.6);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-(--avatar-radius) align-middle",
        tint?.bg,
        tint?.fg,
      )}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {Icon ? <Icon style={{ width: inner, height: inner }} /> : null}
    </span>
  );
}

/** The image shared by DOM avatars and native surfaces. */
export function agentAvatarImage(
  runtime: RuntimeKind,
  avatarObjectUrl?: string | null,
): string {
  return avatarObjectUrl ?? portraitImage(defaultPortraitId(runtime));
}
