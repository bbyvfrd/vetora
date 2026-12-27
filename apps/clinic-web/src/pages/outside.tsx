import { useNavigate } from '@tanstack/react-router'
import { languageNames, languages } from '@vetora/i18n'
import { Button } from '@vetora/ui'
import { useTranslation } from 'react-i18next'
import logo from '../assets/vetora-logo-stacked-reversed.svg'
import { setLanguage } from '../i18n'

/** What the pages outside the shell share (sign in, the lock, what comes before the first page): brand and languages. */

/** The brand panel: the stacked logo and its line. */
export function Brand() {
  const { t } = useTranslation()
  return (
    <>
      <img src={logo} alt={t('app.name')} />
      <p>{t('signin.brandLine')}</p>
    </>
  )
}

/** The language choice in the three languages' own names, which changes the page at once and is kept on this computer. */
export function LanguageChoice() {
  const { t, i18n } = useTranslation()
  return (
    // Layout glue only: the three buttons in a row, without the browser's fieldset frame.
    <fieldset
      aria-label={t('language.label')}
      style={{ display: 'flex', gap: 'var(--space-1)', margin: 0, padding: 0, border: 0, minWidth: 0 }}
    >
      {languages.map((language) => (
        <Button
          key={language}
          variant="ghost"
          size="sm"
          lang={language}
          aria-pressed={i18n.language === language}
          onClick={() => setLanguage(language)}
        >
          {languageNames[language]}
        </Button>
      ))}
    </fieldset>
  )
}

/** End the session and go to the sign in page, for who cannot or will not do what the page asks. */
export function SignOutInstead({ signOut, label }: { signOut: () => Promise<void>; label: string }) {
  const navigate = useNavigate()
  return (
    <Button variant="ghost" fullWidth onClick={() => void signOut().then(() => navigate({ to: '/sign-in' }))}>
      {label}
    </Button>
  )
}
