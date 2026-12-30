// "Desligado por segurança", no lugar do item que mudou por fora do app (S21).
import { openReview, useOffPowers } from '../hooks/useIntegrity'
import { Button } from './ui/Button'
import { Icon } from './ui/Icon'

export function OffNote({ keys }: { keys: string[] }) {
  const off = useOffPowers().find((o) => keys.includes(o.key))
  if (!off) return null
  return (
    <div className="off-note" role="status">
      <Icon name="shield" />
      <span className="off-note__text">Desligado por segurança. {off.effect}.</span>
      <Button onClick={() => openReview(off.key)}>Conferir</Button>
    </div>
  )
}
