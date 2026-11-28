// Configurações de um projeto (aba Configurações). Cada mudança é gravada na hora,
// sem botão de salvar, como nas automações; a tela muda antes e volta atrás se a
// gravação falhar.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ProjectSettings } from '../../../shared/types'
import { messageOf } from '../lib/errors'

export interface ProjectSettingsState {
  /** null enquanto carrega. */
  settings: ProjectSettings | null
  error: string | null
  /** Aplica a mudança e grava. */
  update(change: (current: ProjectSettings) => ProjectSettings): void
}

export function useProjectSettings(projectId: string): ProjectSettingsState {
  const [settings, setSettings] = useState<ProjectSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Última versão confirmada pelo disco, para voltar atrás se uma gravação falhar.
  const saved = useRef<ProjectSettings | null>(null)

  useEffect(() => {
    let alive = true
    window.api.projects
      .getSettings(projectId)
      .then((loaded) => {
        if (!alive) return
        saved.current = loaded
        setSettings(loaded)
      })
      .catch((err) => alive && setError(messageOf(err)))
    return () => {
      alive = false
    }
  }, [projectId])

  // A versão na tela, lida na hora da mudança (duas mudanças seguidas não se perdem).
  const shown = useRef<ProjectSettings | null>(null)
  shown.current = settings

  const update = useCallback(
    (change: (current: ProjectSettings) => ProjectSettings) => {
      if (!shown.current) return
      const next = change(shown.current)
      shown.current = next
      setSettings(next)
      setError(null)
      window.api.projects
        .saveSettings(projectId, next)
        .then((result) => {
          saved.current = result
        })
        .catch((err) => {
          setError(messageOf(err))
          setSettings(saved.current)
        })
    },
    [projectId]
  )

  return { settings, error, update }
}
