export type TemplateEngineType = 'builtin' | 'schema';

export interface TemplateBlueprint {
  layout: {
    type: 'single-column' | 'two-column-left' | 'two-column-right';
    sidebarWidth?: string;
    sidebarSections?: string[];
    maxWidth: number;
    sectionSpacing: number;
  };
  header: {
    style: 'classic' | 'modern-banner' | 'minimal' | 'split';
    alignment: 'left' | 'center' | 'right';
    showBottomBorder: boolean;
    borderThickness?: number;
    backgroundColor?: string;
    nameTransform: 'uppercase' | 'none' | 'capitalize';
    contactSeparator: 'dot' | 'pipe' | 'gap' | 'icons';
  };
  typography: {
    fontFamily: string;
    nameSize: number;
    titleSize: number;
    sectionHeaderSize: number;
    bodySize: number;
    lineHeight: number;
  };
  colors: {
    primary: string;
    secondary: string;
    text: string;
    muted: string;
    background: string;
    sidebarBg?: string;
  };
  sections: {
    headerTransform: 'uppercase' | 'capitalize' | 'none';
    headerDecoration: 'border-bottom' | 'left-accent' | 'background-pill' | 'none';
    bulletStyle: 'disc' | 'hyphen' | 'square' | 'none';
    dateAlignment: 'right' | 'inline';
    skillsDisplay: 'categorized' | 'inline' | 'grid' | 'pills';
  };
}

export interface CreateTemplateInput {
  slug: string;
  name: string;
  description: string;
  category?: string;
  engineType?: TemplateEngineType;
  config: TemplateBlueprint;
  defaultLayout?: Record<string, unknown>;
  previewUrl?: string | null;
  atsScore?: number;
  bestFor?: string;
  features?: string[];
  requiredTier?: string;
  isActive?: boolean;
  isDefault?: boolean;
  sortOrder?: number;
}
