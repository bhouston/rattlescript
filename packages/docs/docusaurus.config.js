const clidoc = require('@clidoc/docusaurus');

function codeTheme(dark) {
  return {
    plain: { color: dark ? '#faf9f5' : '#141413', backgroundColor: dark ? '#2c2b28' : '#f0eee6' },
    styles: [
      { types: ['comment', 'prolog'], style: { color: dark ? '#b0aea5' : '#68665f' } },
      { types: ['keyword', 'boolean', 'number'], style: { color: dark ? '#f19b7e' : '#993f24' } },
      { types: ['function', 'class-name', 'builtin'], style: { color: dark ? '#6a9bcc' : '#315f88' } },
      { types: ['string', 'attr-value'], style: { color: dark ? '#a4bb87' : '#4a6132' } },
    ],
  };
}

module.exports = {
  title: 'RattleScript',
  tagline: 'Write a contract in a comment. Get an input that breaks it.',
  favicon: 'img/logo.svg',
  url: 'https://bhouston.github.io',
  baseUrl: '/rattlescript/',
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: { format: 'md' },
  presets: [
    [
      'classic',
      {
        docs: { sidebarPath: './sidebars.js' },
        blog: false,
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
    [clidoc, { input: 'rattlescript.json', outputDir: 'docs/cli', basePath: '/cli' }],
  ],
  themeConfig: {
    colorMode: { respectPrefersColorScheme: true },
    image: 'img/social-card.png',
    metadata: [
      {
        property: 'og:image:alt',
        content: 'A JavaScript contract and the counterexample RattleScript found: price = 1, coupon = 1, credit = 1.',
      },
    ],
    prism: { theme: codeTheme(false), darkTheme: codeTheme(true) },
    navbar: {
      title: 'RattleScript',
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
            { to: '/docs/rts', label: '.rts modules' },
            { to: '/docs/cli-guide', label: 'CLI' },
            { to: '/docs/api', label: 'API' },
          ],
        },
        { href: 'https://github.com/bhouston/rattlescript', label: 'GitHub', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      links: [{ label: 'Contributing', href: 'https://github.com/bhouston/rattlescript/blob/main/CONTRIBUTING.md' }],
      copyright: 'RattleScript · MIT · Ben Houston · Independent project, not affiliated with Anthropic',
    },
  },
};
