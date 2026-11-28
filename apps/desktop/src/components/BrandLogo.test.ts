import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrandLogo, BrandMark } from './BrandLogo';

describe('BrandLogo', () => {
  it('renders three stacked layers and wordmark across light, dark, and auto themes', () => {
    const lightHtml = renderToStaticMarkup(createElement(BrandLogo, { variant: 'light' }));
    expect(lightHtml).toContain('QA Studio');
    expect(lightHtml).toContain('text-[#0F172A]');
    expect(lightHtml).toContain('#39D5F4');

    const darkHtml = renderToStaticMarkup(
      createElement(BrandLogo, { variant: 'dark', size: 'lg' }),
    );
    expect(darkHtml).toContain('QA Studio');
    expect(darkHtml).toContain('text-[#F8FAFC]');
    expect(darkHtml).toContain('#44E3FA');

    const autoMark = renderToStaticMarkup(createElement(BrandMark, { className: 'size-8' }));
    expect(autoMark).toContain('dark:[--qas-back-a:#44E3FA]');
    expect((autoMark.match(/<rect\b/g) ?? []).length).toBe(3);
  });
});
