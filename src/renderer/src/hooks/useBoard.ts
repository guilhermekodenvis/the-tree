// Quadro de atividades de um projeto, sempre atualizado: cada ação devolve o quadro
// como ficou, e o processo principal avisa (boards:changed) quando uma automação ou
// um agente mexe nele.
//
// Mover (arrastar) muda a tela na hora e só depois grava: esperar o disco deixaria o
// card voltando para o lugar antigo por um instante.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Board, ColumnRules } from '../../../shared/board'
import { messageOf } from '../lib/errors'

export interface BoardState {
  board: Board | null
  error: string | null
  clearError(): void
  addColumn(name: string): Promise<void>
  renameColumn(columnId: string, name: string): Promise<void>
  moveColumn(columnId: string, toIndex: number): Promise<void>
  removeColumn(columnId: string, moveCardsTo: string | null): Promise<void>
  /** Devolve o id do card criado (null se falhou). */
  addCard(columnId: string, title: string): Promise<string | null>
  updateCard(
    cardId: string,
    change: { title?: string; description?: string; rewritten?: boolean }
  ): Promise<void>
  moveCard(cardId: string, columnId: string, toIndex: number): Promise<void>
  removeCard(cardId: string): Promise<void>
  setRules(columnId: string, rules: ColumnRules): Promise<void>
}

/** Mesma conta do processo principal (boards/store.ts `place`), para mover na hora. */
function placeLocally(board: Board, cardId: string, columnId: string, index: number): Board {
  const card = board.cards.find((c) => c.id === cardId)
  if (!card) return board
  const cards = board.cards.filter((c) => c.id !== cardId)
  const moved = { ...card, columnId }
  const siblings = cards.filter((c) => c.columnId === columnId)
  const target = Math.max(0, Math.min(index, siblings.length))
  if (target < siblings.length) cards.splice(cards.indexOf(siblings[target]), 0, moved)
  else if (siblings.length > 0)
    cards.splice(cards.indexOf(siblings[siblings.length - 1]) + 1, 0, moved)
  else cards.push(moved)
  return { ...board, cards }
}

export function useBoard(projectId: string): BoardState {
  const [board, setBoard] = useState<Board | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Respostas que chegam fora de ordem não podem trazer um quadro mais velho de volta.
  const version = useRef(0)

  const refresh = useCallback(async () => {
    const mine = ++version.current
    try {
      const next = await window.api.boards.get(projectId)
      if (mine === version.current) setBoard(next)
    } catch (err) {
      setError(messageOf(err))
    }
  }, [projectId])

  useEffect(() => {
    void refresh()
    return window.api.boards.onChanged((changed) => {
      if (changed === projectId) void refresh()
    })
  }, [projectId, refresh])

  /** Roda a ação e mostra o quadro que ela devolveu (ou o erro, recarregando). */
  const run = useCallback(
    async (action: () => Promise<Board>): Promise<Board | null> => {
      const mine = ++version.current
      setError(null)
      try {
        const next = await action()
        if (mine === version.current) setBoard(next)
        return next
      } catch (err) {
        setError(messageOf(err))
        await refresh()
        return null
      }
    },
    [refresh]
  )

  const api = window.api.boards
  return {
    board,
    error,
    clearError: () => setError(null),
    addColumn: async (name) => void (await run(() => api.addColumn(projectId, name))),
    renameColumn: async (columnId, name) =>
      void (await run(() => api.renameColumn(projectId, columnId, name))),
    moveColumn: async (columnId, toIndex) => {
      setBoard((current) => {
        if (!current) return current
        const column = current.columns.find((c) => c.id === columnId)
        if (!column) return current
        const columns = current.columns.filter((c) => c.id !== columnId)
        columns.splice(Math.max(0, Math.min(toIndex, columns.length)), 0, column)
        return { ...current, columns }
      })
      await run(() => api.moveColumn(projectId, columnId, toIndex))
    },
    removeColumn: async (columnId, moveCardsTo) =>
      void (await run(() => api.removeColumn(projectId, columnId, moveCardsTo))),
    addCard: async (columnId, title) => {
      const before = new Set(board?.cards.map((c) => c.id))
      const next = await run(() => api.addCard(projectId, columnId, title))
      return next?.cards.find((c) => !before.has(c.id))?.id ?? null
    },
    updateCard: async (cardId, change) =>
      void (await run(() => api.updateCard(projectId, cardId, change))),
    moveCard: async (cardId, columnId, toIndex) => {
      setBoard((current) => (current ? placeLocally(current, cardId, columnId, toIndex) : current))
      await run(() => api.moveCard(projectId, cardId, columnId, toIndex))
    },
    removeCard: async (cardId) => void (await run(() => api.removeCard(projectId, cardId))),
    setRules: async (columnId, rules) =>
      void (await run(() => api.setRules(projectId, columnId, rules)))
  }
}
