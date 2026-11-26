import { describe, expect, it } from 'vitest';
import { html } from './html.ts';

const DANGEROUS = `&<>"'`;

describe('html', () => {
  it('échappe les cinq caractères dangereux de toute valeur interpolée', () => {
    expect(html`<p>${DANGEROUS}</p>`.toString()).toBe('<p>&amp;&lt;&gt;&quot;&#39;</p>');
  });

  it('laisse intact le texte littéral du gabarit', () => {
    expect(html`<b class="a">gras</b>`.toString()).toBe('<b class="a">gras</b>');
  });

  it('interpole un nombre en texte', () => {
    expect(html`<i>${42}</i>`.toString()).toBe('<i>42</i>');
  });

  it('place chaque valeur à son emplacement, dans l ordre', () => {
    expect(html`${'a'}-${'b'}-${'c'}`.toString()).toBe('a-b-c');
  });

  it('insère un fragment sûr tel quel', () => {
    const inner = html`<em>${'x'}</em>`;
    expect(html`<p>${inner}</p>`.toString()).toBe('<p><em>x</em></p>');
  });

  it('échappe une chaîne même quand elle ressemble à un fragment déjà rendu', () => {
    const rendered = html`<em>x</em>`.toString();
    expect(html`<p>${rendered}</p>`.toString()).toBe('<p>&lt;em&gt;x&lt;/em&gt;</p>');
  });

  it('compose une liste de fragments en conservant l échappement de chacun', () => {
    const items = ['a<b', '"c"'].map((text) => html`<li>${text}</li>`);
    expect(html`<ul>${items}</ul>`.toString()).toBe(
      '<ul><li>a&lt;b</li><li>&quot;c&quot;</li></ul>',
    );
  });

  it('rend une liste vide sans rien insérer', () => {
    expect(html`<ul>${[]}</ul>`.toString()).toBe('<ul></ul>');
  });

  it('n échappe pas deux fois une valeur déjà échappée par un fragment imbriqué', () => {
    const inner = html`${'&'}`;
    expect(html`<p>${inner}</p>`.toString()).toBe('<p>&amp;</p>');
  });
});
