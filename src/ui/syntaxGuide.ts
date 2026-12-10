import { parseSheet } from '../parser/sheetParser';
import { renderSheetToSvgs } from '../renderer/svgEngraver';

interface SyntaxExample {
  title: string;
  description: string;
  code: string;
}

const SYNTAX_EXAMPLES: SyntaxExample[] = [
  {
    title: 'Chord Definitions, Whitespace & Sections',
    description:
      'Define chords once at the top with @Name = frets (Low E → High e, "." = unchanged, a–f = frets 10–15), then reference them cleanly as [G] or [Em7]. Group beats freely with spaces, separate systems with blank lines, and label sections with [Section Name].',
    code: `n=4\ng=2\nc=0\n\n# Chord definitions (Low E -> High e)\n@G   = 320033\n@Em7 = 022033\n\n[Intro]\ng = [G] 145-4 - 5-6 - 145-4 - 5-6 | [Em7] 1-3 - 4-5 - 4-3 - 4-5`,
  },
  {
    title: 'Strums, Percussion & Grace Notes',
    description:
      'Use "1>6" (downstrum), "6>1" (upstrum), "<" (soft/return brush), "x" (slap mute), "y" (body tap), "5.1" or "(6.10)" (circled fret overrides), and "+6.2" (half-step grace note). Inline chord overrides like [(D)xx0232] still work anytime.',
    code: `n=4\ng=2\nc=0\n@D = xx0232\n\n[Techniques]\ng = [D] 3>6- - 6>3-x - 3>6-5<6 - 6.2-+6.3 | (1.8)(2.y)- - (1.3)(2.x)-y - x(3>5)-(6.10)`,
  },
  {
    title: 'Vocal Melody, Ties & Lyrics',
    description:
      'Add v= (or v1= and v2= for duets) with pitch(start,end) spaced freely by beat. Use "-" to tie across beats or bars, and l= with hyphenated syllables aligned automatically.',
    code: `n=4\ng=2\nc=0\n@C = x32010\n@G = 320033\n\n[Chorus]\ng = [C] 26-4 - 6-4 - 6-4 - 6-4     | [G] 15-3 - 5-3 - 5-3 - 5-3\nv = c5(1,2) d5(3) e5(4,6) c5(7,8)  | -(1,2) b5(3) a5(4,5) g(6,8)\nl = Sing-ing a-long                | to the song`,
  },
];

/**
 * Populate the syntax reference modal with live SVG-engraved notation examples.
 */
export function renderSyntaxGuideContent(container: HTMLElement): void {
  container.innerHTML = '';

  const intro = document.createElement('p');
  intro.className = 'guide-intro';
  intro.innerHTML =
    'Sheets begin with metadata (<code>n=</code> beats per measure, <code>g=</code> subdivisions per beat, <code>c=</code> capo, optional <code>bpm=</code>) and reusable chord definitions (<code>@G = 320033</code>). Use <code>[Verse]</code> / <code>[Chorus]</code> for section markers, blank lines between systems, <code>#</code> for comments, and spaces anywhere in <code>g=</code> or <code>v=</code> to group beats. Legacy <code>_Section</code> and <code>[(G)320033]</code> syntax remains 100% supported.';
  container.appendChild(intro);

  for (const ex of SYNTAX_EXAMPLES) {
    const card = document.createElement('section');
    card.className = 'guide-example';

    const h3 = document.createElement('h3');
    h3.textContent = ex.title;
    card.appendChild(h3);

    const desc = document.createElement('p');
    desc.textContent = ex.description;
    card.appendChild(desc);

    const pre = document.createElement('pre');
    pre.className = 'guide-code';
    pre.textContent = ex.code;
    card.appendChild(pre);

    const preview = document.createElement('div');
    preview.className = 'guide-preview';
    const parsed = parseSheet(ex.code, ex.title);
    const svgs = renderSheetToSvgs(parsed, {
      systemWidth: 760,
      showMeasureNumbers: false,
    });
    for (const s of svgs) {
      preview.appendChild(s.svg);
    }
    card.appendChild(preview);

    container.appendChild(card);
  }

  const cheatTable = document.createElement('section');
  cheatTable.className = 'guide-cheatsheet';
  cheatTable.innerHTML = `
    <h3>Quick Symbol Reference</h3>
    <div class="cheat-grid">
      <div><code>n=4</code> / <code>g=2</code> / <code>c=2</code><span>Beats, subdivisions, capo</span></div>
      <div><code>@G = 320033</code><span>Header chord definition</span></div>
      <div><code>[Verse 1]</code> / <code>blank line</code><span>Section marker / new system</span></div>
      <div><code># comment</code><span>Ignored comment line</span></div>
      <div><code>g=</code> / <code>v1=</code> / <code>v2=</code><span>Guitar, Lead, Harmony tracks</span></div>
      <div><code>l1=</code> / <code>l2=</code> / <code>t=</code><span>Synced lyrics &amp; freeform text</span></div>
      <div><code>[G]</code> / <code>[(G)320033]</code><span>Chord ref / inline override</span></div>
      <div><code>145</code> / <code>5.1</code> / <code>(6.10)</code><span>Pluck strings / override fret</span></div>
      <div><code>1&gt;6</code> / <code>6&gt;1</code> / <code>5&lt;6</code><span>Downstrum / upstrum / soft brush</span></div>
      <div><code>x</code> / <code>y</code> / <code>+6.2</code><span>Slap mute / body tap / grace note</span></div>
    </div>
  `;
  container.appendChild(cheatTable);
}
