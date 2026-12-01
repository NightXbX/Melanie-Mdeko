import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

interface Toast {
  id: number
  message: string
  // true : la dernière action de la base (⌘Z) ; une fonction : l'annulation propre à un écran.
  undoable: boolean | (() => void)
}

interface AppContextValue {
  // Change à chaque modification des données : les écrans s'en servent pour se recharger.
  dataVersion: number
  refresh(): void
  notify(message: string, undoable?: boolean | (() => void)): void
  undo(): Promise<void>
}

const AppContext = createContext<AppContextValue | null>(null)

// Écrans qui ont leur propre ⌘Z (retirer le dernier trait dessiné, par exemple) : le plus récent passe en premier.
const undoHandlers: (() => boolean)[] = []

export function useUndoHandler(handler: () => boolean, enabled = true): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!enabled) return
    const fn = () => ref.current()
    undoHandlers.push(fn)
    return () => {
      undoHandlers.splice(undoHandlers.indexOf(fn), 1)
    }
  }, [enabled])
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext)
  if (!value) throw new Error('useApp doit être utilisé dans AppProvider')
  return value
}

const isEditable = (el: Element | null) =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(el.type)) ||
  (el instanceof HTMLElement && el.isContentEditable)

export function AppProvider({ children }: { children: ReactNode }) {
  const [dataVersion, setDataVersion] = useState(0)
  const [toast, setToast] = useState<Toast | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const refresh = useCallback(() => setDataVersion((v) => v + 1), [])

  const notify = useCallback((message: string, undoable: boolean | (() => void) = false) => {
    clearTimeout(timer.current)
    setToast({ id: Date.now(), message, undoable })
    timer.current = setTimeout(() => setToast(null), 6000)
  }, [])

  const undo = useCallback(async () => {
    const result = await window.mdeko.undo()
    if (result) {
      refresh()
      notify(result.label)
    } else {
      notify('Rien à annuler')
    }
  }, [notify, refresh])

  // ⌘Z : dans un champ de texte, on annule la frappe ; sinon la dernière action.
  useEffect(
    () =>
      window.mdeko.onMenu((command) => {
        if (command !== 'undo') return
        if (isEditable(document.activeElement)) document.execCommand('undo')
        else if (!undoHandlers.at(-1)?.()) void undo()
      }),
    [undo]
  )

  return (
    <AppContext.Provider value={{ dataVersion, refresh, notify, undo }}>
      {children}
      {toast && (
        <div className="toast" role="status" key={toast.id}>
          <span>{toast.message}</span>
          {toast.undoable && (
            <button
              type="button"
              onClick={() => {
                setToast(null)
                if (typeof toast.undoable === 'function') toast.undoable()
                else void undo()
              }}
            >
              Annuler
            </button>
          )}
        </div>
      )}
    </AppContext.Provider>
  )
}
