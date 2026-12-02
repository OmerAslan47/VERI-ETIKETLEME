import { useEffect, useRef, useState } from 'react';

type Props = {
  name: string;
  onLeave: () => void;
  onDone: () => void;
};

// Opening animation: crosshair draws a bounding box, commits it with corner handles and reveals the app name tag.
export default function Splash({ name, onLeave, onDone }: Props) {
  const [fade, setFade] = useState<'none' | 'normal' | 'fast'>('none');
  const onLeaveRef = useRef(onLeave);
  const onDoneRef = useRef(onDone);
  onLeaveRef.current = onLeave;
  onDoneRef.current = onDone;

  useEffect(() => {
    let left = false;
    let doneTimer: number | undefined;
    const beginLeave = (fast: boolean) => {
      if (left) return;
      left = true;
      setFade(fast ? 'fast' : 'normal');
      onLeaveRef.current();
      doneTimer = window.setTimeout(() => onDoneRef.current(), fast ? 150 : 300);
    };
    const skip = () => beginLeave(true);
    const leaveTimer = window.setTimeout(() => beginLeave(false), 1350);
    addEventListener('keydown', skip);
    addEventListener('pointerdown', skip, { passive: true });
    return () => {
      clearTimeout(leaveTimer);
      clearTimeout(doneTimer);
      removeEventListener('keydown', skip);
      removeEventListener('pointerdown', skip);
    };
  }, []);

  const cls = fade === 'fast' ? 'splash splash-skip' : fade === 'normal' ? 'splash splash-leave' : 'splash';

  return (
    <div className={cls} aria-hidden="true">
      <div className="splash-stage">
        <svg className="splash-svg" viewBox="0 0 240 150" width="240" height="150">
          <line className="splash-cross-x" x1="40" y1="0" x2="40" y2="150" />
          <line className="splash-cross-y" x1="0" y1="46" x2="240" y2="46" />
          <rect className="splash-box" x="40" y="46" width="0" height="0" />
          <rect className="splash-handle splash-h1" x="35" y="41" width="10" height="10" />
          <rect className="splash-handle splash-h2" x="195" y="41" width="10" height="10" />
          <rect className="splash-handle splash-h3" x="195" y="125" width="10" height="10" />
          <rect className="splash-handle splash-h4" x="35" y="125" width="10" height="10" />
        </svg>
        <span className="splash-tag">
          <bdi>{name}</bdi>
        </span>
      </div>
    </div>
  );
}
