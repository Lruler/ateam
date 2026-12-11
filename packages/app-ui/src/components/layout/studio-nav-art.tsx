import type { JSX } from "react";

import "./studio-navigation.css";

const art = {
  chat: (
    <>
      <path
        className="back"
        d="M8.1 10.7c0-2.6 2.5-4.2 6.8-4.2s7.2 1.9 7.2 5v2.4c0 1.6-.8 2.9-2.1 3.8l.4 2.8c0 .5-.4.7-.8.5l-3.1-1.8-1.6.1c-4.1 0-6.8-1.9-6.8-4.8z"
      />
      <path
        className="front"
        d="M2 8.8c0-3.6 3.1-5.8 8.1-5.8s8 2.1 8 5.8v1.5c0 3.5-3.1 5.7-8 5.7l-1.6-.1-3.9 2.3c-.4.2-.8 0-.7-.5l.5-3.4A5 5 0 0 1 2 10z"
      />
      <path className="shine" d="M5.2 7.1c.6-1.2 2-1.8 3.8-1.9" />
      <g className="ink-fill">
        <circle cx="7.1" cy="10.3" r="1.05" />
        <circle cx="12.5" cy="10.3" r="1.05" />
      </g>
    </>
  ),
  activity: (
    <>
      <path
        className="back"
        d="M6 17h11c1.3 0 2-1.3 1.4-2.3l-1-1.7c-.5-1-.6-2.9-.6-4.2 0-2.8-2.3-5-5.1-5s-5.2 2.2-5.2 5c0 1.7-.2 3.2-.7 4.1L4.6 15c-.6 1 .2 2 1.4 2Z"
      />
      <path
        className="front"
        d="M4.6 15.1c1.5.4 3.8.6 7 .6 3.3 0 5.3-.2 6.8-.7.8.7 1.2 1.5.7 2.1-.8 1-3.9 1.5-7.6 1.5s-6.9-.4-7.5-1.4c-.4-.6-.1-1.4.6-2.1Z"
      />
      <path className="soft" d="M9.6 18.7c.2 2.4 3.7 2.8 4.2 0" />
      <path className="foil" d="m18.2 2 .7 1.8 1.9.7-1.9.8-.7 1.9-.8-1.9-1.9-.8 1.9-.7z" />
      <path className="shine" d="M8.7 9.8c0-1.9 1-3.2 2.5-3.7" />
    </>
  ),
  projects: (
    <>
      <path className="back" d="m4.4 5.4 12.4-2.9 3.3 1.8.3 14.7-12.6 3.1-3.6-2.2z" />
      <path className="soft" d="m4.7 5.7 12.2-2.8 2.3 1.2L7 7.2z" />
      <path className="front" d="m7.1 7.1 12.8-3v14.5L7.2 21.5z" />
      <path className="ink-line" d="m5.4 6.6.1 11.6" />
      <path
        className="foil"
        d="m13.2 8.1 1.2 2.6 2.5.4-2.2 1.9-.5 2.7-1.6-1.9-2.5.6 1.3-2.5-.6-2.2 2 .6z"
      />
    </>
  ),
  tasks: (
    <>
      <rect className="back" x="4.3" y="4.7" width="15.8" height="17.1" rx="2.9" />
      <path
        className="front"
        d="M6 4.7h10.1c1.5 0 2.6.9 2.6 2.5v10.3l-3.8 3.1H6c-1.5 0-2.5-1.2-2.5-2.7V7.4c0-1.6 1-2.7 2.5-2.7Z"
      />
      <path className="soft" d="M14.8 20.4v-1.6c0-.9.6-1.5 1.5-1.5h2.3" />
      <rect className="soft" x="7.9" y="2.5" width="6.9" height="4.2" rx="1.6" />
      <path className="ink-line" d="m6.9 12 1.6 1.6 3.1-3.2m-1.5 5.7h3.3" />
    </>
  ),
  members: (
    <>
      <path
        className="back"
        d="M12 16.6c0-2.4 1.9-4.3 4.9-4.3s5.2 2 5.2 4.5v1.7c0 .7-.6 1.2-1.3 1.2h-7.6c-.7 0-1.2-.5-1.2-1.2z"
      />
      <circle className="soft" cx="16.9" cy="8.1" r="3.8" />
      <path
        className="front"
        d="M1.8 17.9c0-3.1 2.4-5.3 6.3-5.3s6.4 2.3 6.4 5.3v1.5c0 .9-.6 1.5-1.5 1.5H3.3c-1 0-1.5-.6-1.5-1.5z"
      />
      <path className="back" d="m6.1 13.1 2.1 2.4 2.1-2.4" />
      <circle className="soft" cx="8.1" cy="7.5" r="4.4" />
      <path className="shine" d="M5.6 6.7c.3-.9 1.1-1.5 2.1-1.6" />
    </>
  ),
  computers: (
    <>
      <path
        className="back"
        d="M5 4h14.5c1.1 0 2 .9 1.8 2l-1.4 10.2c-.1 1-1 1.6-2 1.6H4.1c-.9 0-1.6-.8-1.5-1.7L4 5.3c.1-.8.5-1.3 1-1.3Z"
      />
      <path className="front" d="M5.5 6.4h13.4l-1 8.5H4.4z" />
      <path
        className="soft"
        d="M2.6 17H20l2 2.2c.4.5.2 1.3-.5 1.4l-3 .5H3.4L1.6 20c-.4-.3-.4-.8-.2-1.2z"
      />
      <path className="ink-line" d="m7.8 9.2 1.5 1.3-1.7 1.4m4.1 0h2" />
      <path className="shine" d="M9 18.5h5.5" />
    </>
  ),
  settings: (
    <>
      <path
        className="front"
        d="m14.1 2.6.7 2.3 1.3.6 2.2-1 2.2 2.2-1 2.2.5 1.4 2.2.8v3l-2.3.7-.6 1.3 1 2.2-2.2 2.1-2.1-.9-1.4.5-.8 2.1h-3l-.7-2.2-1.3-.6-2.2 1-2.2-2.2 1-2.1-.5-1.4L2.7 14v-3l2.1-.7.6-1.3-1-2.3 2.2-2.1 2.2 1 1.3-.6.9-2.4z"
      />
      <circle className="back" cx="12.5" cy="12.5" r="4.4" />
      <circle className="soft" cx="12.5" cy="12.3" r="2.6" />
      <path className="shine" d="M7.8 9.6c.6-1.2 1.5-2 2.8-2.4" />
    </>
  ),
} as const;

export type StudioNavSection = keyof typeof art;

/** Original two-tone illustrations for the desktop Studio rail. The ordinary
 *  monochrome glyph remains the visible fallback in every other shell. */
export function StudioNavArt({ section }: { section: StudioNavSection }): JSX.Element {
  return (
    <svg
      className="studio-rail-art"
      data-section={section}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {art[section]}
    </svg>
  );
}
