import type { Key } from '../../i18n/index.ts';

// Contract for the routing/support agents: one agent per labeling module, suggestions only.
// This app trains no models; users train the suggested model elsewhere.
// TODO: İleride eklenecek: her etiketleme modülü için bu sözleşmeyi uygulayan ajan ve öneri paneli.

/** What an agent looks at: a summary of the dataset and its labels. */
export interface LabelSummary {
  /** Labeling module id, e.g. 'image-2d'. */
  modality: string;
  itemCount: number;
  /** Label count per label type, e.g. { bbox: 1200, polygon: 40 }. */
  labelsByType: Record<string, number>;
}

/** One suggestion for the agent panel. */
export interface Suggestion {
  /** Model or model family to train elsewhere, e.g. a light detector or a segmentation model. */
  model: string;
  /** i18n key of the reason shown to the user. */
  reasonKey: Key;
}

export interface RoutingAgent {
  modality: string;
  suggest(summary: LabelSummary): Suggestion[];
}
