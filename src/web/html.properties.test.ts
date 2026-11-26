import { fc, test } from '@fast-check/vitest';
import { expect } from 'vitest';
import { html } from './html.ts';

const anyText = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  fc.constantFrom('<', '>', '&', '"', "'"),
);

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

function decode(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&');
}

test.prop([anyText])('aucune chaîne interpolée ne produit `<` ni `"` non échappé', (text) => {
  const out = html`<p>${text}</p>`.toString();
  const inner = out.slice('<p>'.length, out.length - '</p>'.length);
  expect(inner).not.toMatch(/[<>"']/);
});

test.prop([anyText])('l échappement est réversible : rien n est perdu ni ajouté', (text) => {
  const out = html`<p>${text}</p>`.toString();
  expect(decode(out.slice('<p>'.length, out.length - '</p>'.length))).toBe(text);
});

test.prop([anyText])(
  'une valeur en attribut ne peut ni fermer l attribut ni ouvrir une balise',
  (text) => {
    const out = html`<a title="${text}">x</a>`.toString();
    expect(count(out, '"')).toBe(2);
    expect(count(out, '<')).toBe(2);
  },
);

test.prop([fc.array(anyText, { maxLength: 8 })])(
  'une liste de fragments garde exactement la structure du gabarit',
  (texts) => {
    const items = texts.map((text) => html`<li>${text}</li>`);
    const out = html`<ul>${items}</ul>`.toString();
    expect(count(out, '<')).toBe(2 + 2 * texts.length);
    expect(count(out, '"')).toBe(0);
  },
);
