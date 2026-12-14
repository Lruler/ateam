import { useEffect, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AVATAR_PORTRAITS, NEUTRAL_AVATAR_PORTRAIT } from "@/lib/agent-portraits";

const FACES = [AVATAR_PORTRAITS.gpt, AVATAR_PORTRAITS.claude, AVATAR_PORTRAITS.gemini].filter(
  (url) => url !== undefined,
);
const FACE_PX = 18;
const HOLD_MS = 1400;

/** The menu glyph for "Make avatar": three portraits taking turns, each rising in
 *  from below and growing into place. Reduced motion holds the first face. */
export function AvatarMakerGlyph() {
  const reducedMotion = useReducedMotion();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (reducedMotion || FACES.length < 2) {
      return;
    }

    const timer = window.setInterval(
      () => setIndex((current) => (current + 1) % FACES.length),
      HOLD_MS,
    );

    return () => window.clearInterval(timer);
  }, [reducedMotion]);

  return (
    // The face overflows the 14px icon slot on purpose: a composed head is unreadable at 14px.
    <span
      aria-hidden
      className="relative block shrink-0 overflow-hidden rounded-full"
      style={{ width: FACE_PX, height: FACE_PX }}
    >
      <AnimatePresence initial={false}>
        <motion.span
          key={index}
          className="absolute inset-0"
          initial={{ y: FACE_PX * 0.6, scale: 0.5, opacity: 0 }}
          animate={{ y: 0, scale: 1, opacity: 1 }}
          exit={{ y: -FACE_PX * 0.6, scale: 0.5, opacity: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 26 }}
        >
          <img
            src={FACES[index] ?? NEUTRAL_AVATAR_PORTRAIT}
            alt=""
            draggable={false}
            className="size-full"
          />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
