// Menu groups, in display order.
export const CATEGORIES = ['labeling', 'local', 'routing', 'market'] as const;
export type Category = (typeof CATEGORIES)[number];

// Contract that every module slot exports from src/modules/<id>/index.ts.
export interface ModuleManifest {
  /** Unique kebab-case id; also the i18n key prefix `module.<id>.*`. */
  id: string;
  category: Category;
  icon: string;
  /** Planned sub-features (kebab-case ids). Each stays "not implemented yet" until it has real code. */
  slots: readonly string[];
}
