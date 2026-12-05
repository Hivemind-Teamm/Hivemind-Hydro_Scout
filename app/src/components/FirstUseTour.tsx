'use client';

import { useEffect, useState } from 'react';

export interface FirstUseTourStep {
  selector: string;
  title: string;
  description: string;
}

interface FirstUseTourProps {
  steps: FirstUseTourStep[];
  onComplete: () => void;
}

type TargetRect = { top: number; right: number; bottom: number; left: number; width: number; height: number };

export default function FirstUseTour({ steps, onComplete }: FirstUseTourProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null);
  const step = steps[stepIndex];

  useEffect(() => {
    const update = () => {
      const target = document.querySelector(step.selector);
      if (!target) {
        setTargetRect(null);
        return;
      }
      const rect = target.getBoundingClientRect();
      setTargetRect({ top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width: rect.width, height: rect.height });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [step.selector]);

  const finish = () => onComplete();
  const previous = () => setStepIndex(index => Math.max(0, index - 1));
  const next = () => {
    if (stepIndex === steps.length - 1) finish();
    else setStepIndex(index => index + 1);
  };

  const padding = 8;
  // Client components can be prerendered by Next, so keep browser dimensions
  // behind a guard for the initial server render.
  const viewportHeight = typeof window === 'undefined' ? 640 : window.innerHeight;
  const viewportWidth = typeof window === 'undefined' ? 320 : window.innerWidth;
  const cardTop = targetRect
    ? Math.min(viewportHeight - 210, Math.max(14, targetRect.bottom + 18))
    : 92;
  const cardLeft = targetRect
    ? Math.min(viewportWidth - 320, Math.max(12, targetRect.left))
    : Math.max(12, (viewportWidth - 320) / 2);

  return (
    <div className="pointer-events-auto fixed inset-0 z-[5000]" role="dialog" aria-modal="true" aria-labelledby="guided-tour-title">
      <div className="absolute inset-0 bg-black/45" />
      {targetRect && (
        <div
          className="pointer-events-none fixed rounded-xl border-2 border-[#FED42E] shadow-[0_0_0_9999px_rgba(0,0,0,0.18),0_0_26px_rgba(254,212,46,0.9)]"
          style={{ top: targetRect.top - padding, left: targetRect.left - padding, width: targetRect.width + padding * 2, height: targetRect.height + padding * 2 }}
        />
      )}
      <section className="absolute w-[min(19rem,calc(100vw-1.5rem))] rounded-2xl border border-white/20 bg-white p-4 shadow-2xl dark:bg-neutral-900" style={{ top: cardTop, left: cardLeft }}>
        <span className="absolute -top-2 left-7 h-4 w-4 rotate-45 border-l border-t border-white/20 bg-white dark:bg-neutral-900" aria-hidden="true" />
        <div className="relative">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#e0353b]">Guided tour {stepIndex + 1} of {steps.length}</p>
          <h2 id="guided-tour-title" className="mt-1 text-base font-extrabold text-neutral-900 dark:text-white">{step.title}</h2>
          <p className="mt-2 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">{step.description}</p>
          <div className="mt-4 flex items-center justify-between gap-3">
            <button type="button" onClick={finish} className="text-xs font-semibold text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-white">Skip tour</button>
            <div className="flex gap-2">
              {stepIndex > 0 && <button type="button" onClick={previous} className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-bold text-neutral-600 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800">Back</button>}
              <button type="button" onClick={next} className="rounded-lg bg-[#e0353b] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#c42d32]">{stepIndex === steps.length - 1 ? 'Finish' : 'Next'}</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
