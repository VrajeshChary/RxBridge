import type { Transition, Variants } from "framer-motion";

export const SWISS_EASE = [0.22, 1, 0.36, 1] as const;

export const HERO_REVEAL_DELAYS = {
  eyebrow: 0,
  headline: 0.06,
  subtitle: 0.12,
  workspace: 0.18,
} as const;

export const SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 30,
};

export function createRevealTransition(delay = 0, duration = 0.45): Transition {
  return {
    duration,
    delay,
    ease: SWISS_EASE,
  };
}

export const STAGGER_CONTAINER: Variants = {
  hidden: {},
  visible: {
    transition: {
      staggerChildren: 0.05,
    },
  },
};

export const STAGGER_ITEM: Variants = {
  hidden: { opacity: 0, y: 12 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.38,
      ease: SWISS_EASE,
    },
  },
};

export const HERO_ITEM_INITIAL = { opacity: 0, y: 16 };
export const HERO_ITEM_ANIMATE = { opacity: 1, y: 0 };
