import { ModuleHeader, PlannedSlots } from '../../Placeholder.tsx';
import type { ScreenProps } from '../../screens.ts';
import AudioTool from './AudioTool.tsx';
import ClassMapTool from './ClassMapTool.tsx';
import ConvertTool from './ConvertTool.tsx';
import Format3dTool from './Format3dTool.tsx';
import FramesTool from './FramesTool.tsx';
import PrelabelTool from './PrelabelTool.tsx';
import manifest from './index.ts';

// Data preparation: the tools that work today, then the slots that are still planned.
export default function Screen({ t, lang }: ScreenProps) {
  return (
    <article className="screen">
      <ModuleHeader manifest={manifest} t={t} />
      <FramesTool t={t} lang={lang} />
      <AudioTool t={t} lang={lang} />
      <ConvertTool t={t} lang={lang} />
      <Format3dTool t={t} lang={lang} />
      <ClassMapTool t={t} lang={lang} />
      <PrelabelTool t={t} lang={lang} />
      <PlannedSlots manifest={manifest} t={t} ready={['frame-extract', 'audio-cut', 'format-convert', 'format-3d', 'class-map', 'prelabel-hooks']} />
    </article>
  );
}
