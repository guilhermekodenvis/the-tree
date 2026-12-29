// "Cópias dos dados": abre pelo menu do ícone do app. Só mostra; não apaga nem volta cópia.
import { useEffect, useState } from 'react'
import type { DataBackup } from '../../../shared/types'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'

const when = (at: number): string =>
  new Date(at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

export function BackupsWindow() {
  const [open, setOpen] = useState(false)
  /** null = não deu para ler. */
  const [list, setList] = useState<DataBackup[] | null>([])

  useEffect(
    () =>
      window.api.backups.onOpen(() => {
        window.api.backups.list().then(setList, () => setList(null))
        setOpen(true)
      }),
    []
  )
  if (!open) return null
  const close = (): void => setOpen(false)
  return (
    <Modal
      title="Cópias dos dados"
      onClose={close}
      footer={
        <>
          <Button onClick={() => void window.api.backups.openFolder()}>Abrir a pasta</Button>
          <Button variant="accent" onClick={close}>
            Fechar
          </Button>
        </>
      }
    >
      <div className="key-form">
        <p>
          Antes de cada atualização, o The Tree guarda uma cópia. Ficam as 2 últimas, só neste
          computador.
        </p>
        {list === null && (
          <p className="notice" role="alert">
            Não deu para ler as cópias.
          </p>
        )}
        {list?.length === 0 && (
          <p className="text-caption">
            Nenhuma cópia ainda. A primeira é feita na próxima atualização.
          </p>
        )}
        {list && list.length > 0 && (
          <ul className="settings-list">
            {list.map((copy) => (
              <li key={copy.at} className="settings-row">
                Versão {copy.version} · {when(copy.at)}
              </li>
            ))}
          </ul>
        )}
        <p className="text-caption">
          Entram: conversas, agentes, skills adicionadas, automações, quadros e configurações.
        </p>
        <p className="text-caption">
          Não entram: os arquivos dos seus projetos, as contas abertas no navegador e os arquivos de
          trabalho dos chats rápidos. A atualização não mexe neles.
        </p>
        <p className="text-caption">
          O que você apagou no app continua nas cópias feitas antes. Some quando elas saem das 2
          últimas.
        </p>
        <p className="text-caption">
          Para voltar a uma cópia, peça ajuda antes. Não mexa nos arquivos com o app aberto.
        </p>
      </div>
    </Modal>
  )
}
