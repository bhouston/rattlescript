const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const clidoc = require('@clidoc/docusaurus');

// Only the first table covers study forks. Projects using VerifyScript have their own homepage section.
const studyIndex = readFileSync(join(__dirname, 'docs/case-studies/index.md'), 'utf8');
const forks = studyIndex.split(/^## Projects that use VerifyScript$/m)[0];
const studies = Array.from(
  forks.matchAll(/^\| \[([^\]]+)\]\(([^)]+)\.md\) *\| *(\d+) *\|/gm),
  ([, name, slug, bugs]) => ({ name, slug, bugs: Number(bugs) }),
).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));

const codeTheme = {
  plain: { color: '#fff3cf', backgroundColor: '#201b19' },
  styles: [
    { types: ['comment', 'prolog'], style: { color: '#d7c9ae' } },
    { types: ['keyword', 'boolean', 'number'], style: { color: '#ffce36' } },
    { types: ['function', 'class-name', 'builtin'], style: { color: '#ff9081' } },
    { types: ['string', 'attr-value'], style: { color: '#bde4ad' } },
  ],
};

const midnightCodeTheme = {
  plain: { color: '#e5eaf2', backgroundColor: '#080f1b' },
  styles: [
    { types: ['comment', 'prolog'], style: { color: '#acbbcd' } },
    { types: ['keyword', 'boolean', 'number'], style: { color: '#9ecbff' } },
    { types: ['function', 'class-name', 'builtin'], style: { color: '#ffca39' } },
    { types: ['string', 'attr-value'], style: { color: '#a8e1c0' } },
  ],
};

const url = 'https://verifyscript.org';
const title = 'VerifyScript';
const description = 'JSDoc-powered formal verification tool for JavaScript and TypeScript.';
const socialCardAlt =
  'A JavaScript contract and the counterexample VerifyScript found: price = 1, coupon = 1, credit = 1.';

// Raw tags preserve both colors when the metadata renderer deduplicates names.
const themeColor = (scheme, content) => ({
  tagName: 'meta',
  attributes: { name: 'theme-color', media: `(prefers-color-scheme: ${scheme})`, content },
});

module.exports = {
  title,
  tagline: 'Write a contract in a comment. Get an input that breaks it.',
  favicon: 'img/logo.svg',
  url,
  trailingSlash: true,
  customFields: { description, studies },
  headTags: [
    { tagName: 'link', attributes: { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/img/favicon-32x32.png' } },
    { tagName: 'link', attributes: { rel: 'apple-touch-icon', sizes: '180x180', href: '/img/apple-touch-icon.png' } },
    { tagName: 'link', attributes: { rel: 'manifest', href: '/site.webmanifest' } },
    themeColor('light', '#ffce36'),
    themeColor('dark', '#111928'),
    {
      tagName: 'script',
      attributes: { type: 'application/ld+json' },
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: title,
        url: url + '/',
        description,
      }),
    },
  ],
  baseUrl: '/',
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: { format: 'md' },
  presets: [
    [
      'classic',
      {
        docs: { sidebarPath: './sidebars.js' },
        blog: false,
        googleTagManager: { containerId: 'GTM-MQLWGCQX' },
        sitemap: { ignorePatterns: ['/docs/case-studies/ci{,/}', '/docs/case-studies/open-source{,/}'] },
        theme: { customCss: './src/css/custom.css' },
      },
    ],
  ],
  plugins: [
    [
      'docusaurus-plugin-typedoc',
      {
        id: 'core',
        entryPoints: ['../core/src/index.ts'],
        tsconfig: '../core/tsconfig.json',
        out: 'docs/api/core',
        readme: 'none',
        entryFileName: 'index',
        sidebar: { autoConfiguration: false },
        disableSources: true,
        hidePageHeader: true,
        hideBreadcrumbs: true,
      },
    ],
    [clidoc, { input: 'verifyscript.json', outputDir: 'docs/cli', basePath: '/cli' }],
  ],
  themeConfig: {
    colorMode: { defaultMode: 'light', respectPrefersColorScheme: false },
    image: 'img/social-card.png',
    metadata: [
      { property: 'og:site_name', content: title },
      { property: 'og:image:alt', content: socialCardAlt },
      { name: 'twitter:site', content: '@BenHouston3D' },
      { name: 'twitter:image:alt', content: socialCardAlt },
    ],
    prism: { theme: codeTheme, darkTheme: midnightCodeTheme },
    navbar: {
      title: 'VerifyScript',
      logo: { alt: '', src: 'img/logo.svg' },
      items: [
        { to: '/docs', label: 'Get Started', activeBaseRegex: '/docs/?$' },
        { to: '/docs/tutorial', label: 'Tutorial' },
        { to: '/playground', label: 'Playground' },
        { to: '/docs/case-studies', label: 'Case studies' },
        {
          type: 'dropdown',
          label: 'Docs',
          items: [
            { to: '/docs', label: 'Get started', activeBaseRegex: '/docs/?$' },
            // The regex matches nothing, so this entry is not highlighted along with Get started.
            { to: '/docs#find-the-command-you-need', label: 'Find a command', activeBaseRegex: '(?!)' },
            { to: '/docs/common-functions', label: 'Common functions' },
            { to: '/docs/jsdoc', label: 'JSDoc' },
            { to: '/docs/diagnostics', label: 'Diagnostics' },
            { to: '/docs/vts', label: '.vts modules' },
            { to: '/docs/cli-guide', label: 'CLI' },
            { to: '/docs/api', label: 'API' },
          ],
        },
        { href: 'https://github.com/bhouston/verifyscript', label: 'GitHub', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      copyright: 'Made with ❤️ by <a href="https://ben3d.ca">Ben Houston</a>',
    },
  },
};
