import { OptionDefaults } from 'typedoc';

export default {
  blockTags: [...OptionDefaults.blockTags, '@ensures'],
  // Contract expressions contain operators that Markdown would interpret as markup.
  excludeTags: [...OptionDefaults.excludeTags, '@ensures'],
};
