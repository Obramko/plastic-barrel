export interface ColourException {
  /** From the repository root. */
  file: string;
  /** As `check.ts` reports them: hex in lower case, functions as written. */
  colours: string[];
  why: string;
}

/**
 * Raw colours in the web app that are not looks: data, or places that cannot read a token. Anything
 * else takes a token. `docs/design/style-guide.md` says when an entry belongs here.
 */
export const EXCEPTIONS: ColourException[] = [
  {
    file: 'packages/web/src/app/Brand.tsx',
    colours: ['#ece9e2', '#e6c381', '#d9b064'],
    why: 'The logo is a drawn mark, the same as favicon.svg; it does not follow the tokens.',
  },
  {
    file: 'packages/web/src/app/tabIcon.ts',
    colours: ['#5ec796', '#f29452', '#f27474', '#181a1f'],
    why: "A canvas cannot read CSS variables. A test holds the dot to the tokens; the ring is favicon.svg's background.",
  },
  {
    file: 'packages/web/src/features/printer/meshColours.ts',
    colours: [
      '#313695',
      '#4575b4',
      '#74add1',
      '#abd9e9',
      '#e0f3f8',
      '#ffffbf',
      '#fee090',
      '#fdae61',
      '#f46d43',
      '#d73027',
      '#a50026',
    ],
    why: 'A bed mesh takes the height scale people know from Fluidd, blue through yellow to red, not the tokens (owner, 2026-11-15).',
  },
  {
    file: 'packages/web/src/app/GoogleButton.tsx',
    colours: [
      '#ea4335',
      '#4285f4',
      '#fbbc05',
      '#34a853',
      '#8e918f',
      '#131314',
      '#e3e3e3',
      '#1f1f20',
    ],
    why: "Google's sign-in branding fixes its button for a dark page and the four colours of its G; they are Google's mark, not the app's look (Google spec 5.1).",
  },
  {
    file: 'packages/web/src/ui/QrCode.tsx',
    colours: ['#fff', '#000'],
    why: 'A QR code stays black on white in any theme, or a scanner misses it.',
  },
  {
    file: 'packages/web/src/ui/ColourChooser.tsx',
    colours: [
      '#ffffff',
      '#000000',
      '#808080',
      '#e53935',
      '#fb8c00',
      '#fdd835',
      '#43a047',
      '#1e88e5',
      '#8e24aa',
      '#ec407a',
      '#795548',
    ],
    why: 'The filament colours a person can pick: data that is stored, not a look of the app.',
  },
  {
    file: 'packages/web/src/ui/ColourChooser.tsx',
    colours: ['#00000000', 'hsb(0, 0%, 50%)'],
    why: 'Values for the React Aria colour controls: no swatch chosen, and where the picker starts.',
  },
  {
    file: 'packages/web/src/ui/ColourChooser.tsx',
    colours: ['#1a1a1a'],
    why: 'The sample text in the colour code field.',
  },
  {
    file: 'packages/web/src/features/printer/lightColours.ts',
    colours: ['#f5f1ea', '#ffc98a', '#ff4d4d', '#3ecf72', '#4d8dff', '#ffffff'],
    why: 'The colours a printer light can take: stored values, and the swatch of each.',
  },
  {
    file: 'packages/web/src/features/settings/LightSettingsFields.tsx',
    colours: ['#ffffff'],
    why: 'The stored value of white light.',
  },
  {
    file: 'packages/web/src/features/settings/lightDraft.ts',
    colours: ['#ffffff'],
    why: 'The stored value of white light.',
  },
];
