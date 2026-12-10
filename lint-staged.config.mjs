export default {
  "hg_admin/**/*.{js,jsx,ts,tsx}": [
    "pnpm --dir hg_admin exec prettier --cache --ignore-unknown --write",
    "pnpm --dir hg_admin exec eslint --cache --fix"
  ],
  "hg_admin/**/*.{json,md}": [
    "pnpm --dir hg_admin exec prettier --cache --ignore-unknown --write"
  ],
  "hg_admin/**/*.vue": [
    "pnpm --dir hg_admin exec prettier --write",
    "pnpm --dir hg_admin exec eslint --cache --fix",
    "pnpm --dir hg_admin exec stylelint --fix --allow-empty-input"
  ],
  "hg_admin/**/*.{css,scss,html}": [
    "pnpm --dir hg_admin exec prettier --cache --ignore-unknown --write",
    "pnpm --dir hg_admin exec stylelint --fix --allow-empty-input"
  ]
};
