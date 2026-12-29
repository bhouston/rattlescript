const clidoc = require('@clidoc/docusaurus');

function codeTheme(dark) {
  return {
    plain: { color: dark ? '#f9faff' : '#14162b', backgroundColor: dark ? '#212642' : '#edeffb' },
    styles: [
      { types: ['comment', 'prolog'], style: { color: dark ? '#aeb8d7' : '#59617b' } },
      { types: ['keyword', 'boolean', 'number'], style: { color: dark ? '#b6afff' : '#5648bd' } },
      { types: ['function', 'class-name', 'builtin'], style: { color: dark ? '#85baff' : '#2558b3' } },
      { types: ['string', 'attr-value'], style: { color: dark ? '#83dbd3' : '#10685f' } },
    ],
  };
}

const url = 'https://verifyscript.org';
const title = 'VerifyScript';
const description =
  'Write contracts in JSDoc and check them locally with VerifyScript. Find inputs that break JavaScript and TypeScript functions and turn them into regression tests.';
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
  customFields: { description },
  headTags: [
    { tagName: 'link', attributes: { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/img/favicon-32x32.png' } },
    { tagName: 'link', attributes: { rel: 'apple-touch-icon', sizes: '180x180', href: '/img/apple-touch-icon.png' } },
    { tagName: 'link', attributes: { rel: 'manifest', href: '/site.webmanifest' } },
    themeColor('light', '#f9faff'),
    themeColor('dark', '#14162b'),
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
    colorMode: { respectPrefersColorScheme: true },
    image: 'img/social-card.png',
    metadata: [
      { property: 'og:site_name', content: title },
      { property: 'og:image:alt', content: socialCardAlt },
      { name: 'twitter:site', content: '@BenHouston3D' },
      { name: 'twitter:image:alt', content: socialCardAlt },
    ],
    prism: { theme: codeTheme(false), darkTheme: codeTheme(true) },
    navbar: {
      title: 'VerifyScript',
      logo: { alt: '', src: 'img/logo.svg' },
      items: [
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
      links: [{ label: 'Contributing', href: 'https://github.com/bhouston/verifyscript/blob/main/CONTRIBUTING.md' }],
      copyright: 'VerifyScript · MIT · Ben Houston · Independent project, not affiliated with Anthropic',
    },
  },
};
