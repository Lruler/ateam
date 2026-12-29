import type { ReactNode } from "react";
import type { TurnTokenUsage } from "@ateam/shared";
import { t } from "@/lib/i18n";
import "./token-meter.css";

// No ids or gradients in the inline SVG. Multiple meters can be on screen at
// once, including an inspector over the activity panel and a team summary.
export function WingedGem() {
  return (
    <svg className="token-gem" viewBox="0 0 76 56" aria-hidden="true">
      {[false, true].map((right) => (
        <g
          key={String(right)}
          transform={right ? "translate(76) scale(-1 1)" : undefined}
          stroke="#cf995b"
          strokeWidth="1.3"
          strokeLinejoin="round"
        >
          <path
            d="M28 26C21 15 14 19 3 10Q1 20 10 25L6 25Q8 32 17 32L14 34Q21 40 28 33"
            fill="#fffafd"
          />
          <path d="M10 25Q17 25 22 29M16 32L22 32" fill="none" />
        </g>
      ))}
      <path d="M38 1 40 9 46 11 40 13 38 19 36 13 30 11 36 9Z" fill="#f1bf71" />
      <path
        d="M38 12 56 26 38 48 20 26Z"
        fill="#fff6d8"
        stroke="#c18244"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M38 16 52 26 38 43 24 26Z" fill="#eb68ab" />
      <path d="M38 16 43 27 24 26Z" fill="#ffc2df" />
      <path d="M38 43 52 26 43 27Z" fill="#ad53a0" />
      <path d="M38 16 32 26 38 36 44 26Z" fill="#fd89bc" />
      <path d="M32 18 33.5 23 38 24 33.5 25.5 32 31 30.5 25.5 26 24 30.5 23Z" fill="white" />
      <circle cx="38" cy="52" r="2.1" fill="#e5ad58" />
    </svg>
  );
}

export function TokenOrbit({ input, output }: { input: number; output: number }) {
  const sum = input + output;
  const percent = sum > 0 ? (100 * input) / sum : 0;
  return (
    <div className="token-orbit" aria-hidden="true">
      <svg viewBox="0 0 112 112" fill="none">
        <g stroke="var(--turn-gold)">
          <circle cx="56" cy="56" r="51" opacity=".6" strokeWidth=".7" />
          <circle
            cx="56"
            cy="56"
            r="36"
            opacity=".8"
            strokeWidth="1.6"
            pathLength="120"
            strokeDasharray=".7 3.3"
          />
          <path d="M56 2 110 56 56 110 2 56Z" strokeWidth=".6" opacity=".45" />
        </g>
        <g strokeWidth="7" transform="rotate(-90 56 56)">
          <circle cx="56" cy="56" r="43" stroke={sum ? "var(--turn-out)" : "var(--border)"} />
          {percent > 0 && (
            <circle
              cx="56"
              cy="56"
              r="43"
              stroke="var(--turn-in)"
              pathLength="100"
              strokeDasharray={percent + " 100"}
            />
          )}
        </g>
        <path
          d="M56 0 58 5 63 7 58 9 56 15 54 9 49 7 54 5Z M8 48 10 54 15 56 10 58 8 64 6 58 1 56 6 54Z M105 50l1.6 4.5L111 56l-4.4 1.5L105 62l-1.5-4.5L99 56l4.5-1.5Z"
          fill="var(--turn-gold)"
        />
        <circle cx="56" cy="107" r="2.4" fill="var(--turn-gold)" />
      </svg>
    </div>
  );
}

export function TokenBreakdown({ usage }: { usage: TurnTokenUsage }) {
  const {
    cached_input_tokens: cached,
    cache_write_tokens: write,
    reasoning_tokens: reasoning,
  } = usage;
  if (cached === undefined && write === undefined && reasoning === undefined) return null;
  return (
    <div className="token-breakdown">
      {cached !== undefined && (
        <span>
          {t("agents.cacheReadTokens")} <b>{cached.toLocaleString()}</b>
        </span>
      )}
      {write !== undefined && (
        <span>
          {t("agents.cacheWriteTokens")} <b>{write.toLocaleString()}</b>
        </span>
      )}
      {reasoning !== undefined && (
        <span>
          {t("agents.reasoningTokens")} <b>{reasoning.toLocaleString()}</b>
        </span>
      )}
    </div>
  );
}

// Input and output partition reported usage, not the size of the native
// context window. Cache and reasoning are subsets and never form extra slices.
export function TokenMeter({
  title,
  input,
  output,
  usage,
  missing,
  children,
}: {
  title: string;
  input: number;
  output: number;
  usage?: TurnTokenUsage;
  missing?: string;
  children?: ReactNode;
}) {
  return (
    <div className="token-meter">
      <TokenOrbit input={input} output={output} />
      <div className="token-meter-main">
        <div className="token-meter-label">
          {title}
          {usage && <span>{usage.model || usage.source}</span>}
        </div>
        {missing ? (
          <p>{missing}</p>
        ) : (
          <>
            <strong className="token-meter-total">
              {(input + output).toLocaleString()} <small>tokens</small>
            </strong>
            <div className="token-meter-legend">
              <span>
                {t("agents.inputTokens")} <b>{input.toLocaleString()}</b>
              </span>
              <span>
                {t("agents.outputTokens")} <b>{output.toLocaleString()}</b>
              </span>
            </div>
          </>
        )}
      </div>
      {usage && <TokenBreakdown usage={usage} />}
      {children}
    </div>
  );
}
