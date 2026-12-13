import neostandard from 'neostandard'

export default [
  ...neostandard({
    ignores: ['dist/**', 'coverage/**']
  }),
  {
    languageOptions: {
      globals: {
        Temporal: 'readonly'
      }
    }
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        location: 'readonly',
        history: 'readonly',
        navigator: 'readonly',
        CustomEvent: 'readonly',
        HTMLElement: 'readonly'
      }
    }
  }
]
